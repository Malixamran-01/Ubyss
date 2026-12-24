import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';

/// The last answer of each address, in the app's private files, so the inbox stays readable without a connection.
class AnswerCache {
  AnswerCache(this.dir);
  final Directory dir;

  /// Enough for the screens people open; the oldest go first.
  static const _most = 120;

  File _file(String path) => File('${dir.path}/${sha256.convert(utf8.encode(path))}.json');

  Future<void> keep(String path, Object? json) async {
    try {
      await dir.create(recursive: true);
      final file = _file(path);
      // Written beside and moved into place, so a phone that dies mid-write keeps the answer before.
      final part = File('${file.path}.${DateTime.now().microsecondsSinceEpoch}');
      await part.writeAsString(jsonEncode({'at': DateTime.now().toIso8601String(), 'json': json}), flush: true);
      await part.rename(file.path);
      await _trim();
    } on IOException {
      // Without space on the phone the app works as before, only not offline.
    }
  }

  Future<({DateTime at, Object? json})?> read(String path) async {
    try {
      final kept = jsonDecode(await _file(path).readAsString()) as Map<String, Object?>;
      return (at: DateTime.parse(kept['at']! as String), json: kept['json']);
    } on Object {
      return null;
    }
  }

  Future<void> _trim() async {
    final files = [
      await for (final f in dir.list())
        if (f is File) (f, (await f.stat()).modified),
    ];
    if (files.length <= _most) return;
    files.sort((a, b) => a.$2.compareTo(b.$2));
    for (final (f, _) in files.take(files.length - _most)) {
      await f.delete();
    }
  }

  Future<void> clear() async {
    if (await dir.exists()) await dir.delete(recursive: true);
  }
}
