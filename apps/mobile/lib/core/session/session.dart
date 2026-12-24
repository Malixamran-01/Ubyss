import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:path_provider/path_provider.dart';

import '../api/api.dart';
import '../api/cache.dart';
import '../api/models.dart';
import '../link/connection.dart';
import '../link/server_link.dart';

/// Where paired servers and their tokens are kept: the system keychain. Tests give their own.
abstract class Vault {
  Future<String?> read(String key);
  Future<void> write(String key, String? value);
}

class KeychainVault implements Vault {
  // Readable after the first unlock, on this phone only: never carried to another by a backup.
  static const _store = FlutterSecureStorage(iOptions: IOSOptions(accessibility: KeychainAccessibility.first_unlock_this_device));
  @override
  Future<String?> read(String key) => _store.read(key: key);
  @override
  Future<void> write(String key, String? value) => value == null ? _store.delete(key: key) : _store.write(key: key, value: value);
}

final vaultProvider = Provider<Vault>((ref) => KeychainVault());
final cacheRootProvider = Provider<Future<Directory> Function()>((ref) => getApplicationSupportDirectory);

/// The name this phone gives its token in Settings, Phones. Set at start from the phone's own model.
final phoneNameProvider = Provider<String>((ref) => Platform.isIOS ? 'iPhone' : 'Android phone');

/// Whether the last request reached Ubyss.
class Reachable extends Notifier<bool> {
  @override
  bool build() => true;
  void set(bool value) {
    if (state != value) state = value;
  }
}

final reachableProvider = NotifierProvider<Reachable, bool>(Reachable.new);

/// The Ubyss in use: its link, the way to it, and the person signed in.
class Session {
  Session(this.link, this.api, this.me);
  final ServerLink link;
  final Api api;
  final Me me;
}

class Servers {
  const Servers(this.all, this.current);
  final List<ServerLink> all;
  final ServerLink? current;
}

/// Every Ubyss this phone is paired with, and the one in use.
class ServersNotifier extends AsyncNotifier<Servers> {
  static const _list = 'servers', _current = 'current';

  @override
  Future<Servers> build() async {
    final vault = ref.watch(vaultProvider);
    final all = ServerLink.decode(await vault.read(_list));
    final id = await vault.read(_current);
    return Servers(all, all.where((s) => s.id == id).firstOrNull ?? all.firstOrNull);
  }

  Future<void> _save(List<ServerLink> all, ServerLink? current) async {
    final vault = ref.read(vaultProvider);
    await vault.write(_list, all.isEmpty ? null : jsonEncode([for (final s in all) s.toJson()]));
    await vault.write(_current, current?.id);
    state = AsyncData(Servers(all, current));
  }

  /// Pairing the same place again replaces the old pairing instead of listing it twice.
  Future<void> add(ServerLink link) async {
    final before = (await future).all;
    await _save([...before.where((s) => s.id != link.id), link], link);
  }

  Future<void> use(ServerLink link) async => _save((await future).all, link);

  /// Forget a Ubyss on this phone. Its token is revoked too when it can be reached.
  Future<void> remove(ServerLink link) async {
    final all = [...(await future).all.where((s) => s.id != link.id)];
    final root = await ref.read(cacheRootProvider)();
    await AnswerCache(Directory('${root.path}/answers/${link.id}')).clear();
    await _save(all, all.firstOrNull);
  }
}

final serversProvider = AsyncNotifierProvider<ServersNotifier, Servers>(ServersNotifier.new);

/// The token was refused: the phone was removed in Settings, or its 90 days ended.
class SignedOut implements Exception {
  const SignedOut();
}

final sessionProvider = FutureProvider<Session?>((ref) async {
  final link = (await ref.watch(serversProvider.future)).current;
  if (link == null) return null;
  final connection = Connection(link.address);
  ref.onDispose(() => unawaited(connection.close()));
  final root = await ref.watch(cacheRootProvider)();
  final api = Api(
    connection,
    token: link.token,
    cache: AnswerCache(Directory('${root.path}/answers/${link.id}')),
    onReachable: (ok) {
      if (ref.mounted) ref.read(reachableProvider.notifier).set(ok);
    },
  );
  try {
    return Session(link, api, (await api.load('/v1/me', (j) => Me.fromJson(j! as Json))).value);
  } on ApiException catch (e) {
    if (e.status == 401) throw const SignedOut();
    rethrow;
  }
});

/// A stable id for one person at one place, so pairing again finds the pairing before.
String linkId(ServerAddress at, String userId, String orgName) =>
    sha256.convert(utf8.encode('${at.room ?? at.pin ?? at.url}|$userId|$orgName')).toString().substring(0, 24);

/// Trades a pairing code for this phone's own token.
Future<ServerLink> pairWith(PairingLink link, String phoneName) async {
  final connection = Connection(link.address);
  try {
    final api = Api(connection);
    final answer = await api.post('/v1/auth/device/token', {'deviceCode': link.code, 'name': phoneName});
    if (answer['status'] != 'approved') {
      throw const ApiException(410, 'This code has ended', 'Show a new one in Settings, Phones');
    }
    return await finish(connection, link.address, answer);
  } finally {
    await connection.close();
  }
}

Future<ServerLink> finish(Connection connection, ServerAddress address, Json answer) async {
  final token = answer['token']! as String;
  final me = Me.fromJson(await Api(connection, token: token).send('GET', '/v1/me') as Json);
  return ServerLink(id: linkId(address, me.id, me.orgName), address: address, token: token, orgName: me.orgName, userName: me.name);
}

/// Signs in at a web address: [show] opens the approval page in the phone's own browser, and this waits until the
/// person allows it there. Ends quietly, with null, once [wanted] says nobody is waiting any more.
Future<ServerLink?> signInAt(Uri url, String phoneName, {required Future<void> Function(Uri page, String code) show, required bool Function() wanted}) async {
  final at = ServerAddress.web(url);
  final connection = Connection(at);
  try {
    final api = Api(connection);
    final asked = await api.post('/v1/auth/device', {
      'clientName': phoneName,
      'scopes': const ['workspace:read', 'task:run', 'approval:decide', 'workspace:edit', 'connection:read'],
    });
    final page = Uri.parse(asked['verificationUriComplete']! as String);
    // The page to approve on must be the place that was typed, not somewhere its answer points to.
    if (page.origin != url.origin) throw const ApiException(0, 'This address answers for another one', 'Its public address is set to a different place');
    await show(page, asked['userCode'] as String? ?? '');
    var wait = Duration(seconds: (asked['interval'] as num?)?.toInt() ?? 5);
    final until = DateTime.now().add(Duration(seconds: (asked['expiresIn'] as num?)?.toInt() ?? 600));
    while (DateTime.now().isBefore(until)) {
      await Future<void>.delayed(wait);
      if (!wanted()) return null;
      final Json answer;
      try {
        answer = await api.post('/v1/auth/device/token', {'deviceCode': asked['deviceCode'], 'name': phoneName});
      } on Unreachable {
        // The phone may pause the app's network while the browser is in front.
        continue;
      }
      switch (answer['status']) {
        case 'approved':
          return await finish(connection, at, answer);
        case 'slow_down':
          wait += const Duration(seconds: 5);
        case 'denied':
          throw const ApiException(403, 'It was not allowed');
        case 'expired':
          throw const ApiException(410, 'The code has ended');
      }
    }
    throw const ApiException(410, 'The code has ended');
  } finally {
    await connection.close();
  }
}
