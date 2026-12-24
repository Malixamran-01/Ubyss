import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show ProviderOrFamily;

import '../session/session.dart';
import 'api.dart';
import 'live.dart';
import 'models.dart';

/// The session every screen past sign-in has.
Future<Session> _session(Ref ref) async {
  final Session? session = await ref.watch(sessionProvider.future);
  return session!;
}

/// Live updates for as long as someone is signed in and the app is on screen. An event marks what it is about as
/// out of date, and only what is on screen is read again.
final liveProvider = Provider<Live?>((ref) {
  final session = ref.watch(sessionProvider).value;
  if (session == null) return null;
  // Through the container: the lists it refreshes follow topics on this same socket, so they depend on it.
  final invalidate = ref.container.invalidate;
  final due = <String>{};
  Timer? timer;
  void soon(String what) {
    due.add(what);
    timer ??= Timer(const Duration(milliseconds: 250), () {
      timer = null;
      final now = {...due};
      due.clear();
      if (now.contains('inbox')) {
        invalidate(inboxProvider);
        invalidate(inboxCountsProvider);
      }
      if (now.contains('tasks')) {
        invalidate(activeTasksProvider);
        invalidate(workspaceTasksProvider);
        invalidate(workspacesProvider);
      }
      for (final id in now.where((w) => w.startsWith('task:'))) {
        invalidate(taskProvider(id.substring(5)));
      }
    });
  }

  final live = Live(
    session.api,
    onEvent: (type, event) {
      switch (type) {
        case 'run.updated':
          soon('tasks');
          if (event['run'] case {'id': final String id}) soon('task:$id');
        case 'step.updated':
          soon('task:${event['runId']}');
        case 'inbox.updated' || 'notification':
          soon('inbox');
      }
    },
    onMissed: () => refreshAll(invalidate),
  );
  live.follow(['user:${session.me.id}:inbox']);
  // Reachable again: what is on screen may still be the last answers kept.
  ref.listen(reachableProvider, (was, now) {
    if (was == false && now) refreshAll(invalidate);
  });
  final watch = AppLifecycleListener(onResume: live.start, onHide: live.stop);
  if (WidgetsBinding.instance.lifecycleState != AppLifecycleState.hidden) live.start();
  ref.onDispose(() {
    timer?.cancel();
    watch.dispose();
    live.stop();
  });
  return live;
});

void refreshAll(void Function(ProviderOrFamily) invalidate) {
  invalidate(inboxProvider);
  invalidate(inboxCountsProvider);
  invalidate(activeTasksProvider);
  invalidate(workspacesProvider);
  invalidate(workspaceProvider);
  invalidate(workspaceTasksProvider);
  invalidate(taskProvider);
}

/// Keeps live updates of [topics] coming while a provider is in use.
void _follow(Ref ref, List<String> topics) {
  final live = ref.watch(liveProvider);
  live?.follow(topics);
  ref.onDispose(() => live?.unfollow(topics));
}

enum InboxView { all, needs, done, problems }

/// How much of a long list has been asked for: it grows a page at a time as the end comes near.
class Pages extends Notifier<int> {
  Pages(this.list);
  final String list;
  static const size = 30;
  @override
  int build() => 1;
  void more() => state++;
}

final pagesProvider = NotifierProvider.autoDispose.family<Pages, int, String>(Pages.new);

class Listing<T> {
  const Listing(this.items, {required this.more, this.savedAt});
  final List<T> items;
  final bool more;
  final DateTime? savedAt;
}

/// Pages 1 to [pages] of a newest-first list, one after the other: each starts where the one before ended.
Future<Listing<T>> _listing<T>(Api api, String path, int pages, T Function(Json) parse, String Function(T) cursor) async {
  final items = <T>[];
  DateTime? savedAt;
  for (var i = 0; i < pages; i++) {
    final before = items.isEmpty ? '' : '&before=${Uri.encodeQueryComponent(cursor(items.last))}';
    final page = await api.load('$path${path.contains('?') ? '&' : '?'}limit=${Pages.size}$before', (j) => listOf(j, parse));
    items.addAll(page.value);
    savedAt ??= page.savedAt;
    if (page.value.length < Pages.size) return Listing(items, more: false, savedAt: savedAt);
  }
  return Listing(items, more: true, savedAt: savedAt);
}

final inboxProvider = FutureProvider.autoDispose.family<Listing<InboxItem>, InboxView>((ref, view) async {
  final pages = ref.watch(pagesProvider('inbox:${view.name}'));
  final session = await _session(ref);
  return _listing(session.api, view == InboxView.all ? '/v1/inbox' : '/v1/inbox?view=${view.name}', pages, InboxItem.fromJson, (i) => i.cursor);
});

final inboxCountsProvider = FutureProvider.autoDispose<InboxCounts>((ref) async {
  final session = await _session(ref);
  return (await session.api.load('/v1/inbox/counts', (j) => InboxCounts.fromJson(j! as Json))).value;
});

final workspacesProvider = FutureProvider.autoDispose<Loaded<List<Workspace>>>((ref) async {
  final session = await _session(ref);
  return session.api.load('/v1/workspaces', (j) => listOf(j, Workspace.fromJson));
});

final workspaceProvider = FutureProvider.autoDispose.family<Loaded<Workspace>, String>((ref, id) async {
  final session = await _session(ref);
  return session.api.load('/v1/workspaces/$id', (j) => Workspace.fromJson(j! as Json));
});

/// Tasks going on now, in every workspace.
final activeTasksProvider = FutureProvider.autoDispose<Loaded<List<Run>>>((ref) async {
  final session = await _session(ref);
  final all = ref.watch(workspacesProvider.select((w) => w.value?.value.map((x) => x.id).join(',') ?? ''));
  _follow(ref, [for (final id in all.split(',')) if (id.isNotEmpty) 'workspace:$id:runs']);
  return session.api.load('/v1/tasks', (j) => listOf(j, Run.fromJson));
});

final workspaceTasksProvider = FutureProvider.autoDispose.family<Listing<Run>, String>((ref, id) async {
  _follow(ref, ['workspace:$id:runs']);
  final pages = ref.watch(pagesProvider('tasks:$id'));
  final session = await _session(ref);
  return _listing(session.api, '/v1/workspaces/$id/tasks', pages, Run.fromJson, (r) => r.cursor);
});

final taskProvider = FutureProvider.autoDispose.family<Loaded<Run>, String>((ref, id) async {
  _follow(ref, ['run:$id']);
  final session = await _session(ref);
  return session.api.load('/v1/tasks/$id', (j) => Run.fromJson(j! as Json));
});

/// The faces of workspaces, by id, for rows that only carry a name.
final avatarProvider = Provider.autoDispose.family<String?, String>(
  (ref, id) => ref.watch(workspacesProvider.select((w) => w.value?.value.where((x) => x.id == id).firstOrNull?.avatar)),
);

final fileProvider = FutureProvider.autoDispose.family<Uint8List, String>((ref, id) async {
  final session = await _session(ref);
  return session.api.download('/v1/files/$id');
});

/// What the phone can do. Each waits for the server's word: nothing is shown as done before it is.
class Actions {
  Actions(this.ref);
  final Ref ref;

  Future<Api> get _api async => (await ref.read(sessionProvider.future))!.api;

  void _changed([String? taskId]) {
    ref.invalidate(inboxProvider);
    ref.invalidate(inboxCountsProvider);
    ref.invalidate(activeTasksProvider);
    ref.invalidate(workspacesProvider);
    ref.invalidate(workspaceTasksProvider);
    if (taskId != null) ref.invalidate(taskProvider(taskId));
  }

  Future<void> decide(String approvalId, String decision, {String? note, String? taskId}) async {
    try {
      await (await _api).post('/v1/approvals/$approvalId', {'decision': decision, 'note': ?note});
    } finally {
      // On a refusal too: someone else may have answered first, and the screen should show it.
      _changed(taskId);
    }
  }

  Future<void> markRead(String itemId) async {
    await (await _api).post('/v1/inbox/$itemId/read');
    ref.invalidate(inboxProvider);
    ref.invalidate(inboxCountsProvider);
  }

  Future<void> markAllRead() async {
    await (await _api).post('/v1/inbox/read-all');
    ref.invalidate(inboxProvider);
    ref.invalidate(inboxCountsProvider);
  }

  Future<void> resume(String taskId) async {
    await (await _api).post('/v1/tasks/$taskId/resume');
    _changed(taskId);
  }

  Future<void> cancel(String taskId) async {
    await (await _api).post('/v1/tasks/$taskId/cancel');
    _changed(taskId);
  }

  Future<Estimate> estimate(String workspaceId, String typeId, Map<String, String> brief) async =>
      Estimate.fromJson(await (await _api).post('/v1/workspaces/$workspaceId/estimate', {'taskTypeId': typeId, 'brief': brief}));

  /// [once] names this attempt, so trying again after a lost connection cannot start the task twice.
  Future<Run> start(String workspaceId, String typeId, Map<String, String> brief, {required String once}) async {
    final run = Run.fromJson(await (await _api).post('/v1/workspaces/$workspaceId/tasks', {'taskTypeId': typeId, 'brief': brief}, {'idempotency-key': once}));
    _changed();
    return run;
  }

  /// Ends this phone's own token, so the pairing is gone from the computer too.
  Future<void> endToken() async {
    final session = await ref.read(sessionProvider.future);
    final token = session?.link.token;
    if (session == null || token == null) return;
    for (final t in await session.api.send('GET', '/v1/tokens') as List<Object?>) {
      if (t case {'id': final String id, 'prefix': final String prefix} when prefix.length >= 8 && token.startsWith(prefix)) {
        await session.api.send('DELETE', '/v1/tokens/$id');
      }
    }
  }
}

final actionsProvider = Provider<Actions>(Actions.new);
