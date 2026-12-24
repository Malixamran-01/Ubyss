import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';

import 'server_link.dart';
import 'tunnel.dart';

/// How the phone reaches Ubyss right now.
enum Via { web, network, relay }

/// Ubyss could not be reached. Nothing was changed by the request.
class Unreachable implements Exception {
  const Unreachable(this.message);
  final String message;
  @override
  String toString() => message;
}

String pinOf(List<int> der) => base64Url.encode(sha256.convert(der).bytes).replaceAll('=', '');

/// Accepts one certificate only: the computer this phone was paired with. No authority can vouch for another.
HttpClient pinnedClient(String pin) =>
    HttpClient(context: SecurityContext(withTrustedRoots: false))
      ..badCertificateCallback = (cert, host, port) => pinOf(cert.der) == pin;

/// Finds the way to one Ubyss and opens requests on it. For someone's own computer it tries the network the
/// phone is on first, then the relay, and looks again when the way it was using stops working.
class Connection {
  Connection(this.address) : client = address.isComputer ? pinnedClient(address.pin!) : HttpClient() {
    client
      ..connectionTimeout = const Duration(seconds: 12)
      ..idleTimeout = const Duration(seconds: 30)
      ..autoUncompress = true;
  }

  final ServerAddress address;
  final HttpClient client;
  RelayTunnel? _tunnel;
  Future<Uri>? _base;
  Via? via;

  Future<Uri> base() => _base ??= _find().onError<Object>((e, s) {
    _base = null;
    Error.throwWithStackTrace(e, s);
  });

  Future<Uri> _find() async {
    if (address.url case final url?) {
      via = Via.web;
      return url;
    }
    final near = await _nearest();
    if (near != null) {
      via = Via.network;
      return Uri.parse('https://$near');
    }
    if (address.relay case final relay? when address.room != null) {
      final tunnel = _tunnel ??= await RelayTunnel.start(relay, address.room!);
      via = Via.relay;
      return Uri(scheme: 'https', host: '127.0.0.1', port: tunnel.port);
    }
    throw const Unreachable('Your computer is not on this network');
  }

  /// The first of the computer's own addresses that answers with its certificate.
  Future<String?> _nearest() async {
    if (address.hosts.isEmpty) return null;
    final found = Completer<String?>();
    await Future.any([
      found.future,
      Future.wait([
        for (final at in address.hosts)
          _answers(at).then((ok) {
            if (ok && !found.isCompleted) found.complete(at);
          }),
      ]),
    ]);
    if (!found.isCompleted) found.complete(null);
    return found.future;
  }

  Future<bool> _answers(String at) async {
    final cut = at.lastIndexOf(':');
    try {
      final socket = await SecureSocket.connect(
        at.substring(0, cut),
        int.parse(at.substring(cut + 1)),
        context: SecurityContext(withTrustedRoots: false),
        onBadCertificate: (cert) => pinOf(cert.der) == address.pin,
        timeout: const Duration(milliseconds: 1500),
      );
      socket.destroy();
      return true;
    } on Object {
      return false;
    }
  }

  /// Look for the way again: after the phone changed networks, or a request could not connect.
  void forget() => _base = null;

  Future<HttpClientRequest> open(String method, String path) async {
    // Nothing has been sent until this returns, so trying a second way is safe for every kind of request.
    for (var attempt = 0; ; attempt++) {
      final at = await base();
      try {
        return await client.openUrl(method, at.resolve(path));
      } on Object catch (e) {
        if (e is! IOException && e is! TimeoutException) rethrow;
        forget();
        if (!address.isComputer || attempt > 0) throw Unreachable(_words(e));
      }
    }
  }

  /// The live update socket, on the same way as every request.
  Future<WebSocket> socket(String path, Map<String, String> headers) async {
    final at = (await base()).resolve(path);
    return WebSocket.connect(
      '${at.replace(scheme: at.scheme == 'http' ? 'ws' : 'wss')}',
      headers: headers,
      customClient: client,
    ).timeout(const Duration(seconds: 15));
  }

  String _words(Object e) {
    if (via == Via.relay && _tunnel?.problem != null) return _tunnel!.problem!;
    if (e is HandshakeException && '$e'.contains('CERTIFICATE_VERIFY_FAILED')) return address.isComputer ? 'This is not the computer you paired with' : 'The connection is not secure';
    return address.isComputer ? 'Your computer cannot be reached' : 'Ubyss cannot be reached';
  }

  Future<void> close() async {
    client.close(force: true);
    await _tunnel?.close();
  }
}
