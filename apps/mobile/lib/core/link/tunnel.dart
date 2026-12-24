import 'dart:async';
import 'dart:io';

/// A port on this phone whose every connection is carried to the computer by the relay.
///
/// The app speaks TLS through it to the computer itself, so the relay only sees sealed bytes, and requests,
/// live updates and files work the same as on the same network.
class RelayTunnel {
  RelayTunnel._(this._server, this._relay, this._room);

  final ServerSocket _server;
  final Uri _relay;
  final String _room;
  final _open = <Socket>{};

  /// Why the last connection failed, in words for the person.
  String? problem;

  int get port => _server.port;

  static Future<RelayTunnel> start(Uri relay, String room) async {
    final tunnel = RelayTunnel._(await ServerSocket.bind(InternetAddress.loopbackIPv4, 0), relay, room);
    tunnel._server.listen(tunnel._carry);
    return tunnel;
  }

  Future<void> _carry(Socket local) async {
    _open.add(local);
    // Either side may fail first; both are always taken down together below.
    unawaited(local.done.catchError((Object _) {}));
    WebSocket? far;
    Future<void>? up;
    try {
      far = await WebSocket.connect('$_relay/v1/relay/phone/$_room', compression: CompressionOptions.compressionOff).timeout(const Duration(seconds: 15));
      // addStream on both sides, so a slow phone or a slow line slows the sender instead of filling memory.
      up = far.addStream(local).catchError((Object _) {});
      await Future.any([up, local.addStream(far.where((m) => m is List<int>).cast<List<int>>())]);
      problem = null;
    } on Object {
      problem = 'The relay cannot be reached';
    }
    // Known before the app sees its connection end, so what it tells the person is the reason and not a guess.
    if (far?.closeCode case final code? when code >= 4000) problem = _words(code);
    // The socket's own stream has to end before the relay's end can be closed: a sink takes no close while it is fed.
    local.destroy();
    await up;
    await far?.close().catchError((Object _) {});
    _open.remove(local);
  }

  static String _words(int code) => switch (code) {
    4404 || 4408 => 'Your computer is asleep or offline',
    4429 => 'Too many connections at once',
    _ => 'The relay closed the connection',
  };

  Future<void> close() async {
    await _server.close();
    for (final s in [..._open]) {
      s.destroy();
    }
  }
}
