import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/api/data.dart';
import '../../core/api/models.dart';
import '../../core/session/session.dart';
import '../../ui/format.dart';
import '../../ui/parts.dart';
import '../common.dart';
import '../tasks/new_task.dart';

class WorkspacesPage extends ConsumerWidget {
  const WorkspacesPage({super.key});
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final spaces = ref.watch(workspacesProvider);
    return Column(
      children: [
        const BigTop('Workspaces'),
        OfflineBar(savedAt: spaces.value?.savedAt),
        Expanded(
          child: Loading(
            spaces,
            label: 'Loading workspaces',
            onRetry: () => ref.invalidate(workspacesProvider),
            child: (loaded) {
              final folders = {for (final w in loaded.value) w.folder}.toList()..sort((a, b) => a.isEmpty ? -1 : b.isEmpty ? 1 : a.compareTo(b));
              return Pull(
                onRefresh: () => ref.refresh(workspacesProvider.future),
                children: [
                  if (loaded.value.isEmpty) const Empty('No workspaces yet'),
                  for (final f in folders) ...[
                    if (f.isNotEmpty) Section(f),
                    UbCard(children: [for (final w in loaded.value) if (w.folder == f) _WorkspaceRow(w)]),
                  ],
                ],
              );
            },
          ),
        ),
      ],
    );
  }
}

class _WorkspaceRow extends StatelessWidget {
  const _WorkspaceRow(this.w);
  final Workspace w;
  @override
  Widget build(BuildContext context) => Tap(
    radius: 0,
    shrink: false,
    pressed: Hue.raised,
    onTap: () => context.push('/workspaces/${w.id}'),
    child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(padding: const EdgeInsets.only(top: 2), child: WorkspaceAvatar(id: w.id, value: w.avatar, size: 36)),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(w.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: Type.row),
                const SizedBox(height: 2),
                Ends(
                  Meta([
                    if (w.waiting > 0) Text('${w.waiting} waiting', style: Type.small.tint(Hue.warn)),
                    if (w.running > 0) Row(mainAxisSize: MainAxisSize.min, spacing: 6, children: [const Loader(size: 13), Text('${w.running} running', style: Type.small.tint(Hue.ink2))]),
                    if (w.waiting + w.running == 0) Text('Nothing running', style: Type.small),
                  ]),
                  Spend(w.spent, w.budget),
                ),
                if (w.budget > 0) ...[const SizedBox(height: 8), Meter(w.spent / w.budget)],
              ],
            ),
          ),
        ],
      ),
    ),
  );
}

/// One workspace: its tasks, in the order they need someone.
class WorkspacePage extends ConsumerWidget {
  const WorkspacePage(this.id, {super.key});
  final String id;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final w = ref.watch(workspacesProvider).value?.value.where((x) => x.id == id).firstOrNull;
    final tasks = ref.watch(workspaceTasksProvider(id));
    final canRun = ref.watch(sessionProvider).value?.me.can('task:run') ?? false;
    return UbPage(
      top: Column(
        children: [
          BackTop(middle: w == null ? const SizedBox.shrink() : Semantics(header: true, child: WorkspaceName(id, w.name, avatar: w.avatar, size: 26, style: Type.bar))),
          if (w != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 12),
              child: Ends(Text('Spent this month', style: Type.small), Spend(w.spent, w.budget)),
            ),
          const Hairline(),
          const SizedBox(height: 8),
          OfflineBar(savedAt: tasks.value?.savedAt),
        ],
      ),
      body: Loading(
        tasks,
        label: 'Loading tasks',
        onRetry: () => ref.invalidate(workspaceTasksProvider(id)),
        child: (page) {
          List<Run> of(Set<RunStatus> s) => [for (final t in page.items) if (s.contains(t.status)) t];
          final groups = [
            ('Waiting', of({RunStatus.waiting})),
            ('Running', of({RunStatus.running, RunStatus.queued})),
          ];
          final past = <(String, List<Run>)>[];
          for (final t in page.items) {
            if (t.status.live) continue;
            final day = dayGroup(t.createdAt);
            if (past.isEmpty || past.last.$1 != day) past.add((day, []));
            past.last.$2.add(t);
          }
          return Pull(
            onRefresh: () => ref.refresh(workspaceTasksProvider(id).future),
            onEnd: page.more && !tasks.isLoading ? () => ref.read(pagesProvider('tasks:$id').notifier).more() : null,
            children: [
              if (page.items.isEmpty) const Empty('No tasks yet'),
              for (final (i, (name, list)) in [...groups, ...past].indexed)
                if (list.isNotEmpty) ...[
                  Section(name, count: i < 2 ? list.length : null),
                  UbCard(children: [for (final t in list) TaskRow(t, workspace: false, key: ValueKey(t.id), onTap: () => context.push('/tasks/${t.id}'))]),
                ],
              if (page.more) const Center(child: Loader(size: 20, label: 'Loading more')),
            ],
          );
        },
      ),
      bottom: canRun ? Footer([Expanded(child: UbButton('New task', look: Look.navy, icon: Ic.plus, onTap: () => newTask(context, workspaceId: id)))]) : null,
    );
  }
}
