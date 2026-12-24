import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/api/data.dart';
import '../../core/api/models.dart';
import '../../core/session/session.dart';
import '../../ui/format.dart';
import '../../ui/parts.dart';
import '../common.dart';
import '../inbox/need_card.dart';

/// What needs you, what is running, and what this month has cost.
class HomePage extends ConsumerWidget {
  const HomePage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final name = ref.watch(sessionProvider).value?.me.firstName ?? '';
    final needs = ref.watch(inboxProvider(InboxView.needs));
    final active = ref.watch(activeTasksProvider);
    final spaces = ref.watch(workspacesProvider);
    return Column(
      children: [
        BigTop(name.isEmpty ? greeting() : '${greeting()}, $name'),
        OfflineBar(savedAt: needs.value?.savedAt),
        Expanded(
          child: Loading(
            needs,
            label: 'Loading home',
            onRetry: () => refreshAll(ref.invalidate),
            child: (waiting) {
              final count = ref.watch(inboxCountsProvider).value?.needs ?? waiting.items.length;
              final running = [for (final t in active.value?.value ?? const <Run>[]) if (t.status != RunStatus.waiting) t];
              final all = spaces.value?.value ?? const <Workspace>[];
              final spent = all.fold(0.0, (sum, w) => sum + w.spent);
              final budget = all.fold(0.0, (sum, w) => sum + w.budget);
              return Pull(
                onRefresh: () {
                  ref.invalidate(workspacesProvider);
                  ref.invalidate(activeTasksProvider);
                  ref.invalidate(inboxCountsProvider);
                  return ref.refresh(inboxProvider(InboxView.needs).future);
                },
                children: [
                  Section(
                    'Needs you',
                    count: count,
                    right: count > 3 ? UbButton('See all', small: true, look: Look.link, onTap: () => context.go('/inbox')) : null,
                  ),
                  if (waiting.items.isEmpty) const UbCard(children: [Empty('Nothing needs you')]) else UbCard(children: [for (final i in waiting.items.take(3)) NeedCard(i, key: ValueKey(i.id))]),
                  if (running.isNotEmpty) ...[
                    Section('Running now', count: running.length),
                    UbCard(children: [for (final t in running.take(5)) TaskRow(t, onTap: () => context.push('/tasks/${t.id}'))]),
                  ],
                  if (all.isNotEmpty)
                    Container(
                      padding: const EdgeInsets.all(16),
                      decoration: BoxDecoration(color: Hue.card, border: Border.all(color: Hue.line), borderRadius: BorderRadius.circular(12)),
                      child: Column(
                        spacing: 10,
                        children: [
                          Ends(Text('Spent this month', style: Type.body), Spend(spent, budget, size: 15)),
                          if (budget > 0) Meter(spent / budget),
                        ],
                      ),
                    ),
                ],
              );
            },
          ),
        ),
      ],
    );
  }
}
