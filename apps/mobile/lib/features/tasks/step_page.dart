import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/data.dart';
import '../../ui/format.dart';
import '../../ui/parts.dart';
import '../../ui/prose.dart';
import '../common.dart';
import 'files.dart';
import 'task_page.dart';

/// One step: what it made, or why it failed, and what it cost.
class StepPage extends ConsumerWidget {
  const StepPage(this.taskId, this.stepId, {super.key});
  final String taskId, stepId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final loaded = ref.watch(taskProvider(taskId));
    final step = loaded.value?.value.steps.where((s) => s.id == stepId).firstOrNull;
    final text = step?.output ?? '';
    return UbPage(
      top: BackTop(
        title: step == null ? '' : stepLabel(step.key),
        actions: [if (text.isNotEmpty) IconTap(Ic.copy, 'Copy', onTap: () => Clipboard.setData(ClipboardData(text: text)))],
      ),
      body: step == null
          ? Loading(loaded, label: 'Loading step', onRetry: () => ref.invalidate(taskProvider(taskId)), child: (_) => const Empty('This step is gone'))
          : Pull(
              gap: 16,
              onRefresh: () => ref.refresh(taskProvider(taskId).future),
              children: [
                UbCard(
                  children: [
                    if (step.node != null) Fact('Ran on', step.node!),
                    Fact('Cost', money(step.cost), mono: true),
                    if (step.took != null) Fact(step.finishedAt == null ? 'Running for' : 'Took', duration(step.took!), mono: true),
                    if (step.attempt > 1) Fact('Try', '${step.attempt}', mono: true),
                  ],
                ),
                if (step.error != null) ErrorLine('Failed', why: step.error),
                if (step.status == 'running')
                  Row(children: [const Loader(size: 16), const SizedBox(width: 8), Expanded(child: Text(step.progress.lastOrNull ?? 'Running', style: Type.body))]),
                if (text.isNotEmpty) Prose(text) else if (step.error == null && step.status != 'running' && step.files.isEmpty) const Empty('This step made no text'),
                if (step.files.isNotEmpty) UbCard(children: [for (final f in step.files) FileRow(f)]),
              ],
            ),
    );
  }
}
