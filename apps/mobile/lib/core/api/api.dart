import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import '../link/connection.dart';
import 'cache.dart';

/// Ubyss answered, and said no. [title] and [detail] are its own words.
class ApiException implements Exception {
  const ApiException(this.status, this.title, [this.detail]);
  final int status;
  final String title;
  final String? detail;
  @override
  String toString() => detail == null || detail == title ? title : '$title. $detail';
}

typedef Json = Map<String, Object?>;

/// An answer, and when it was saved if Ubyss could not be reached and this is the last one kept.
class Loaded<T> {
  const Loaded(this.value, [this.savedAt]);
  final T value;
  final DateTime? savedAt;
  bool get offline => savedAt != null;
}

class Api {
  Api(this.connection, {this.token, this.cache, this.onSignedOut, this.onReachable});

  final Connection connection;
  final String? token;
  final AnswerCache? cache;
  final void Function()? onSignedOut;

  /// Told after every request whether Ubyss could be reached.
  final void Function(bool reachable)? onReachable;

  static const _limit = Duration(seconds: 30);

  Map<String, String> get headers => {if (token != null) 'authorization': 'Bearer $token'};

  Future<Object?> send(String method, String path, {Object? body, Map<String, String> extra = const {}}) async {
    final (status, bytes) = await _exchange(method, path, body: body, extra: extra);
    final text = utf8.decode(bytes, allowMalformed: true);
    Object? data;
    try {
      data = text.isEmpty ? null : jsonDecode(text);
    } on FormatException {
      // A proxy or a sign-in page of a public network answered in place of Ubyss.
      throw const Unreachable('This network needs you to sign in first, or the address is not a Ubyss');
    }
    if (status >= 200 && status < 300) return data;
    final problem = data is Json ? data : const <String, Object?>{};
    if (status == 401 && token != null) onSignedOut?.call();
    throw ApiException(status, problem['title'] as String? ?? 'Ubyss answered $status', problem['detail'] as String?);
  }

  Future<(int, Uint8List)> _exchange(String method, String path, {Object? body, Map<String, String> extra = const {}, bool again = false}) async {
    try {
      final request = await connection.open(method, path);
      request.followRedirects = false;
      headers.forEach(request.headers.set);
      extra.forEach(request.headers.set);
      if (body != null) {
        final bytes = utf8.encode(jsonEncode(body));
        request.headers
          ..set('content-type', 'application/json')
          ..contentLength = bytes.length;
        request.add(bytes);
      }
      final response = await request.close().timeout(_limit);
      final out = BytesBuilder(copy: false);
      await for (final part in response.timeout(_limit)) {
        out.add(part);
      }
      onReachable?.call(true);
      return (response.statusCode, out.takeBytes());
    } on Unreachable {
      onReachable?.call(false);
      rethrow;
    } on Object catch (e) {
      if (e is! IOException && e is! TimeoutException) rethrow;
      connection.forget();
      // The way it was using died, as when the phone leaves its Wi-Fi. Reading twice is safe, so look for another way.
      if (method == 'GET' && !again && e is IOException) return _exchange(method, path, extra: extra, again: true);
      onReachable?.call(false);
      throw Unreachable(method == 'GET' ? 'The connection was lost' : 'The connection was lost. Check whether it went through before trying again');
    }
  }

  /// A file as it is.
  Future<Uint8List> download(String path) async {
    final (status, bytes) = await _exchange('GET', path);
    if (status != 200) throw ApiException(status, status == 404 ? 'This file is gone' : 'The file could not be opened');
    return bytes;
  }

  /// Read an address, falling back to the last answer kept on this phone when Ubyss cannot be reached.
  Future<Loaded<T>> load<T>(String path, T Function(Object? json) parse) async {
    try {
      final json = await send('GET', path);
      final value = parse(json);
      unawaited(cache?.keep(path, json));
      return Loaded(value);
    } on Unreachable {
      final kept = await cache?.read(path);
      if (kept == null) rethrow;
      return Loaded(parse(kept.json), kept.at);
    }
  }

  Future<Json> post(String path, [Object body = const <String, Object?>{}, Map<String, String> extra = const {}]) async =>
      await send('POST', path, body: body, extra: extra) as Json? ?? const {};
}

List<T> listOf<T>(Object? json, T Function(Json j) parse) => [for (final j in json! as List<Object?>) parse(j! as Json)];
