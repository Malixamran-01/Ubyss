import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/api/data.dart';
import '../../core/api/models.dart';
import '../../ui/format.dart';
import '../../ui/parts.dart';
import '../common.dart';
import 'need_card.dart';

class InboxPage extends ConsumerStatefulWidget {
  const InboxPage({super.key});
  @override
  ConsumerState<InboxPage> createState() => _InboxPageState();
}

class _InboxPageState extends ConsumerState<InboxPage> with Doing {
  InboxView _view = InboxView.all;

  @override
  Widget build(BuildContext context) {
    final list = ref.watch(inboxProvider(_view));
    final counts = ref.watch(inboxCountsProvider).value;
    return Column(
      children: [
        BigTop(
          'Inbox',
          actions: [
            IconTap(Ic.check, 'Mark all read', onTap: (counts?.unread ?? 0) == 0 ? null : when('read', ref.read(actionsProvider).markAllRead)),
          ],
        ),
        Tabs(
          value: _view.index,
          onChanged: (i) => setState(() => _view = InboxView.values[i]),
          tabs: [('All', counts?.all, false), ('Needs you', counts?.needs, true), ('Done', counts?.done, false), ('Problems', counts?.problems, false)],
        ),
        OfflineBar(savedAt: list.value?.savedAt),
        if (wrongLine != null) Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: wrongLine),
        Expanded(
          child: Loading(
            list,
            label: 'Loading inbox',
            onRetry: () => ref.invalidate(inboxProvider),
            child: (page) => Pull(
              onRefresh: () {
                ref.invalidate(inboxCountsProvider);
                return ref.refresh(inboxProvider(_view).future);
              },
              onEnd: page.more && !list.isLoading ? () => ref.read(pagesProvider('inbox:${_view.name}').notifier).more() : null,
              children: [
                if (page.items.isEmpty)
                  Empty(switch (_view) {
                    InboxView.all => 'Nothing here yet',
                    InboxView.needs => 'Nothing needs you',
                    InboxView.done => 'Nothing finished yet',
                    InboxView.problems => 'No problems',
                  }),
                for (final (day, items) in _byDay(page.items)) ...[
                  Section(day),
                  UbCard(children: [for (final i in items) i.waits ? NeedCard(i, key: ValueKey(i.id)) : NoteRow(i, key: ValueKey(i.id))]),
                ],
                if (page.more) const Center(child: Loader(size: 20, label: 'Loading more')),
              ],
            ),
          ),
        ),
      ],
    );
  }

  static List<(String, List<InboxItem>)> _byDay(List<InboxItem> items) {
    final out = <(String, List<InboxItem>)>[];
    for (final i in items) {
      final day = dayGroup(i.createdAt);
      if (out.isEmpty || out.last.$1 != day) out.add((day, []));
      out.last.$2.add(i);
    }
    return out;
  }
}

/// Something that happened: nothing to answer, unread until it is opened.
class NoteRow extends ConsumerWidget {
  const NoteRow(this.item, {super.key});
  final InboxItem item;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final (icon, color, word) = switch (item.kind) {
      InboxKind.approval => (Ic.approve, Hue.muted, item.ask ?? 'Approval'),
      InboxKind.question => (Ic.question, Hue.muted, 'Answered'),
      InboxKind.result => (Ic.result, Hue.good, item.ask ?? 'Done'),
      InboxKind.problem => (Ic.problem, Hue.bad, item.ask ?? 'Problem'),
      InboxKind.budget => (Ic.budget, Hue.warn, item.ask ?? 'Budget'),
    };
    final unread = item.unread && !item.resolved;
    return UbRow(
      icon: icon,
      iconColor: color,
      title: item.task,
      titleColor: unread ? Hue.ink : Hue.ink2,
      sub: Meta([
        if (item.workspaceId != null) WorkspaceName(item.workspaceId!, item.workspaceName ?? '', avatar: ref.watch(avatarProvider(item.workspaceId!))),
        Text(word, maxLines: 1, overflow: TextOverflow.ellipsis, style: Type.small),
      ]),
      right: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(since(item.createdAt), style: Type.monoSmall),
          if (unread)
            Semantics(
              label: 'Unread',
              child: Container(margin: const EdgeInsets.only(left: 8), width: 8, height: 8, decoration: const BoxDecoration(color: Hue.chart, shape: BoxShape.circle)),
            ),
        ],
      ),
      onTap: () {
        // Opening it is what matters; if the mark cannot be saved now, it stays unread.
        if (unread) ref.read(actionsProvider).markRead(item.id).ignore();
        if (item.runId != null) context.push('/tasks/${item.runId}');
      },
    );
  }
}
