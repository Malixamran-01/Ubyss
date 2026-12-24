import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'api.dart';

/// The live update socket: one per signed-in Ubyss, reconnecting while the app is on screen.
class Live {
  Live(this.api, {required this.onEvent, required this.onMissed});
  final Api api;

  /// The type of event and what it is about.
  final void Function(String type, Json event) onEvent;

  /// Something may have been missed: read everything on screen again.
  final void Function() onMissed;

  final _topics = <String>{};
  WebSocket? _socket;
  Timer? _again;
  int _tries = 0;
  bool _before = false;
  int _lastSeq = 0;
  bool _on = false;

  void start() {
    if (_on) return;
    _on = true;
    _tries = 0;
    unawaited(_connect());
  }

  /// Off while the app is in the background: phones close quiet sockets anyway, and it saves the battery.
  void stop() {
    _on = false;
    _again?.cancel();
    unawaited(_socket?.close());
    _socket = null;
  }

  void follow(Iterable<String> topics) {
    final added = topics.where(_topics.add).toList();
    if (added.isNotEmpty) _subscribe(added);
  }

  void unfollow(Iterable<String> topics) {
    final gone = topics.where(_topics.remove).toList();
    if (gone.isNotEmpty) _socket?.add(jsonEncode({'type': 'unsubscribe', 'topics': gone}));
  }

  void _subscribe(List<String> topics) {
    // The server takes at most 100 topics in one message.
    for (var i = 0; i < topics.length; i += 100) {
      _socket?.add(jsonEncode({'type': 'subscribe', 'topics': topics.sublist(i, min(i + 100, topics.length)), 'lastSeq': _lastSeq}));
    }
  }

  Future<void> _connect() async {
    if (!_on || _socket != null) return;
    try {
      final socket = await api.connection.socket('/v1/realtime', api.headers);
      if (!_on || _socket != null) {
        await socket.close();
        return;
      }
      _socket = socket..pingInterval = const Duration(seconds: 25);
      _tries = 0;
      if (_topics.isNotEmpty) _subscribe([..._topics]);
      // Back after a drop: read what is on screen again, whatever the server still remembers.
      if (_before) onMissed();
      _before = true;
      await for (final m in socket) {
        if (m is String) _read(jsonDecode(m) as Json);
      }
    } on Object catch (e) {
      api.connection.forget();
      if (e is! IOException && e is! TimeoutException && e is! FormatException && e is! Exception) rethrow;
    }
    _socket = null;
    if (!_on) return;
    // Longer each time, up to half a minute, so a computer that is asleep does not drain the phone.
    _again?.cancel();
    _again = Timer(Duration(milliseconds: min(30000, 500 * (1 << min(_tries++, 6)))), () => unawaited(_connect()));
  }

  void _read(Json m) {
    switch (m['type']) {
      case 'hello':
        final seq = (m['seq'] as num?)?.toInt() ?? 0;
        // A lower number means the server restarted and its count began again.
        if (_lastSeq == 0 || seq < _lastSeq) _lastSeq = seq;
      case 'refetch':
        onMissed();
      case 'event':
        final envelope = m['envelope']! as Json;
        _lastSeq = max(_lastSeq, (envelope['seq'] as num?)?.toInt() ?? 0);
        final event = envelope['event']! as Json;
        onEvent(event['type'] as String? ?? '', event);
    }
  }
}
