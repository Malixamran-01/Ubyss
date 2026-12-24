@Tags(['server'])
library;

import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:ubyss_mobile/core/api/api.dart';
import 'package:ubyss_mobile/core/api/cache.dart';
import 'package:ubyss_mobile/core/api/live.dart';
import 'package:ubyss_mobile/core/api/models.dart';
import 'package:ubyss_mobile/core/link/connection.dart';
import 'package:ubyss_mobile/core/link/server_link.dart';
import 'package:ubyss_mobile/core/session/session.dart';

/// Against the real server and relay. Start them first, from the repo's root: node apps/mobile/tool/test-server.mjs
Future<Map<String, Object?>> control(String path) async {
  final http = HttpClient();
  try {
    final res = await (await http.getUrl(Uri.parse('http://127.0.0.1:8794$path'))).close();
    final text = await utf8.decodeStream(res);
    if (res.statusCode != 200) throw StateError(text);
    final json = jsonDecode(text);
    return json is Map<String, Object?> ? json : {'list': json};
  } finally {
    http.close(force: true);
  }
}

void main() {
  Future<PairingLink> code({bool relayOnly = false}) async {
    final link = PairingLink.parse((await control('/pair'))['link']! as String);
    final a = link.address;
    return relayOnly ? PairingLink(ServerAddress.computer(pin: a.pin!, relay: a.relay, room: a.room), link.code) : link;
  }

  for (final (name, relayOnly, cloud, via) in [
    ('on the same network', false, false, Via.network),
    ('through the relay', true, false, Via.relay),
    ('at a web address', false, true, Via.web),
  ]) {
    test('pairs once and reads everything $name', () async {
      final ServerLink link;
      if (cloud) {
        // The approval page's own part is played by the control address.
        link = (await signInAt(Uri.parse('http://127.0.0.1:8791'), 'Test phone', wanted: () => true, show: (page, code) => control('/allow?code=$code')))!;
      } else {
        final pairing = await code(relayOnly: relayOnly);
        link = await pairWith(pairing, 'Test phone');
        // A photographed code is worth nothing afterwards.
        await expectLater(pairWith(pairing, 'Someone else'), throwsA(isA<ApiException>()));
      }
      expect((link.orgName, link.userName), (cloud ? 'Harbour Cloud' : 'Harbour Studio', 'Ana Ruiz'));

      final connection = Connection(link.address);
      addTearDown(connection.close);
      final api = Api(connection, token: link.token);
      final me = await api.load('/v1/me', (j) => Me.fromJson(j! as Json));
      expect(connection.via, via);
      expect(me.value.can('approval:decide'), isTrue);
      final (spaces, inbox, active) = await (
        api.load('/v1/workspaces', (j) => listOf(j, Workspace.fromJson)),
        api.load('/v1/inbox?limit=30&view=needs', (j) => listOf(j, InboxItem.fromJson)),
        api.load('/v1/tasks', (j) => listOf(j, Run.fromJson)),
      ).wait;
      expect(spaces.value.map((w) => w.name), containsAll(['Market research', 'Customer support', 'Finance ops']));
      expect(inbox.value.every((i) => i.waits), isTrue);
      expect(active.value.map((t) => t.status), contains(RunStatus.running));
      final space = await api.load('/v1/workspaces/${spaces.value.firstWhere((w) => w.name == 'Market research').id}', (j) => Workspace.fromJson(j! as Json));
      expect(space.value.taskTypes.expand((t) => t.fields).map((f) => f.kind), containsAll([FieldKind.longtext, FieldKind.select, FieldKind.date]));
    });
  }

  test('live updates arrive through the relay, and a task runs from start to approval', () async {
    final link = await pairWith(await code(relayOnly: true), 'Test phone');
    final connection = Connection(link.address);
    addTearDown(connection.close);
    final api = Api(connection, token: link.token);
    final spaces = await api.load('/v1/workspaces', (j) => listOf(j, Workspace.fromJson));
    final id = spaces.value.firstWhere((w) => w.name == 'Market research').id;
    final space = await api.load('/v1/workspaces/$id', (j) => Workspace.fromJson(j! as Json));
    final type = space.value.taskTypes.firstWhere((t) => t.name == 'Compare suppliers');

    final events = StreamController<(String, Json)>.broadcast();
    final live = Live(api, onEvent: (type, e) => events.add((type, e)), onMissed: () {})
      ..follow(['workspace:$id:runs'])
      ..start();
    addTearDown(live.stop);
    await Future<void>.delayed(const Duration(milliseconds: 500));
    Future<String> reaches(String status) => events.stream
        .where((e) => e.$1 == 'run.updated' && (e.$2['run']! as Json)['title'] == 'Phone test')
        .map((e) => (e.$2['run']! as Json)['status']! as String)
        .firstWhere((s) => s == status)
        .timeout(const Duration(seconds: 20));

    final once = 'phone-test-${DateTime.now().microsecondsSinceEpoch}';
    final waits = reaches('waiting');
    final body = {
      'taskTypeId': type.id,
      'brief': {'topic': 'Phone test'},
    };
    final started = Run.fromJson(await api.post('/v1/workspaces/$id/tasks', body, {'idempotency-key': once}));
    final again = Run.fromJson(await api.post('/v1/workspaces/$id/tasks', body, {'idempotency-key': once}));
    expect(again.id, started.id, reason: 'trying again must not start it twice');
    await waits;
    final task = (await api.load('/v1/tasks/${started.id}', (j) => Run.fromJson(j! as Json))).value;
    expect(task.waiting!.kind, WaitKind.review);
    expect(task.waiting!.made!.output, contains('Sol A'));
    final done = reaches('succeeded');
    await api.post('/v1/approvals/${task.waiting!.approvalId}', {'decision': 'approve'});
    await done;
    await expectLater(api.post('/v1/approvals/${task.waiting!.approvalId}', {'decision': 'approve'}), throwsA(isA<ApiException>()), reason: 'answered once');
  });

  test('refuses another computer, and says when this one is away', () async {
    final a = (await code()).address;
    final other = 'x' * 43;
    // The right addresses with the wrong certificate: never a word is sent to it.
    final wrong = Connection(ServerAddress.computer(pin: other, hosts: a.hosts));
    addTearDown(wrong.close);
    await expectLater(Api(wrong).send('GET', '/v1/health'), throwsA(isA<Unreachable>()));
    final wrongRelay = Connection(ServerAddress.computer(pin: other, relay: a.relay, room: a.room));
    addTearDown(wrongRelay.close);
    await expectLater(Api(wrongRelay).send('GET', '/v1/health'), throwsA(isA<Unreachable>().having((e) => e.message, 'message', 'This is not the computer you paired with')));
    final asleep = Connection(ServerAddress.computer(pin: a.pin!, relay: a.relay, room: 'z' * 43));
    addTearDown(asleep.close);
    await expectLater(Api(asleep).send('GET', '/v1/health'), throwsA(isA<Unreachable>().having((e) => e.message, 'message', 'Your computer is asleep or offline')));
  });

  test('keeps the last answers for when there is no connection', () async {
    final dir = await Directory.systemTemp.createTemp('ubyss-answers');
    addTearDown(() => dir.delete(recursive: true));
    final link = await pairWith(await code(), 'Test phone');
    final near = Connection(link.address);
    addTearDown(near.close);
    final fresh = await Api(near, token: link.token, cache: AnswerCache(dir)).load('/v1/inbox/counts', (j) => InboxCounts.fromJson(j! as Json));
    expect(fresh.offline, isFalse);
    await Future<void>.delayed(const Duration(milliseconds: 300));
    final gone = Connection(ServerAddress.computer(pin: link.address.pin!, hosts: const ['127.0.0.1:1']));
    addTearDown(gone.close);
    var reachable = true;
    final away = Api(gone, token: link.token, cache: AnswerCache(dir), onReachable: (r) => reachable = r);
    final kept = await away.load('/v1/inbox/counts', (j) => InboxCounts.fromJson(j! as Json));
    expect((kept.offline, kept.value.all, reachable), (true, fresh.value.all, false));
    await expectLater(away.load('/v1/workspaces', (j) => j), throwsA(isA<Unreachable>()));
  });

  test('reads another way when the one it was using dies', () async {
    final link = await pairWith(await code(), 'Test phone');
    final open = <Socket>[];
    var dead = false;
    final near = await ServerSocket.bind('127.0.0.1', 0);
    near.listen((phone) async {
      final computer = await Socket.connect('127.0.0.1', 8793);
      open.addAll([phone, computer]);
      // Once it is dead, it takes what is sent and never answers: how a network looks after the phone has left it.
      phone.listen((d) => dead ? phone.destroy() : computer.add(d), onError: (_) {}, onDone: computer.destroy);
      computer.listen(phone.add, onError: (_) {}, onDone: phone.destroy);
    });
    addTearDown(() {
      for (final s in open) {
        s.destroy();
      }
    });
    final a = link.address;
    final connection = Connection(ServerAddress.computer(pin: a.pin!, hosts: ['127.0.0.1:${near.port}'], relay: a.relay, room: a.room));
    addTearDown(connection.close);
    final heard = <bool>[];
    final api = Api(connection, token: link.token, onReachable: heard.add);
    await api.send('GET', '/v1/me');
    expect(connection.via, Via.network);
    dead = true;
    await near.close();
    await api.send('GET', '/v1/me');
    expect(connection.via, Via.relay);
    expect(heard, [true, true]);
  });

  test('a phone that was removed is told so', () async {
    final link = await pairWith(await code(), 'Test phone');
    final connection = Connection(link.address);
    addTearDown(connection.close);
    var out = false;
    final api = Api(connection, token: link.token, onSignedOut: () => out = true);
    final mine = [for (final t in await api.send('GET', '/v1/tokens') as List<Object?>) if (t case {'id': final String id, 'prefix': final String p} when link.token.startsWith(p)) id];
    expect(mine, hasLength(1));
    await api.send('DELETE', '/v1/tokens/${mine.single}');
    await expectLater(api.send('GET', '/v1/me'), throwsA(isA<ApiException>().having((e) => e.status, 'status', 401)));
    expect(out, isTrue);
  });
}
