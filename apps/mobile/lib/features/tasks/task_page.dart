import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/api/data.dart';
import '../../core/api/models.dart';
import '../../core/session/session.dart';
import '../../ui/format.dart';
import '../../ui/parts.dart';
import '../../ui/prose.dart';
import '../common.dart';
import 'decide.dart';
import 'files.dart';

/// One task. What waits on you is the page itself, with the decision under the thumb; the steps are a tab away.
class TaskPage extends ConsumerStatefulWidget {
  const TaskPage(this.id, {super.key});
  final String id;
  @override
  ConsumerState<TaskPage> createState() => _TaskPageState();
}

class _TaskPageState extends ConsumerState<TaskPage> with Doing {
  int? _tab;

  @override
  Widget build(BuildContext context) {
    final loaded = ref.watch(taskProvider(widget.id));
    final task = loaded.value?.value;
    final me = ref.watch(sessionProvider).value?.me;
    if (task == null || me == null) {
      return UbPage(
        top: const BackTop(),
        body: Loading(loaded, label: 'Loading task', onRetry: () => ref.invalidate(taskProvider(widget.id)), child: (_) => const SizedBox.shrink()),
      );
    }
    final waiting = task.waiting;
    final canDecide = me.can('approval:decide');
    final canRun = me.can('task:run');
    final online = ref.watch(reachableProvider);
    final files = {for (final s in task.current) for (final f in s.files) f.id: f, for (final f in task.files) f.id: f}.values.toList();
    // A finished or waiting task opens on what it made; a running or stopped one on its steps.
    final hasResult = waiting != null || (task.status == RunStatus.succeeded && (task.output?.isNotEmpty ?? false));
    final tab = _tab ?? (hasResult ? 0 : 1);
    return UbPage(
      top: Column(
        children: [
          BackTop(
            middle: Tap(
              shrink: false,
              onTap: () => context.push('/workspaces/${task.workspaceId}'),
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 12),
                child: WorkspaceName(task.workspaceId, task.workspaceName, size: 20, avatar: ref.watch(avatarProvider(task.workspaceId)), style: Type.body),
              ),
            ),
            actions: [if (task.status.live && canRun) IconTap(Ic.stop, 'Cancel task', onTap: online && doing == null ? () => _cancel(task) : null)],
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              spacing: 10,
              children: [
                Semantics(header: true, child: Text(task.title, maxLines: 3, overflow: TextOverflow.ellipsis, style: Type.title)),
                StepRail(railOf(task), full: true),
                Ends(StatusText(task.status, word: _word(task, waiting, me)), Spend(task.cost, task.budget)),
              ],
            ),
          ),
          Tabs(
            value: tab,
            onChanged: (i) => setState(() => _tab = i),
            tabs: [(waiting != null && waiting.kind != WaitKind.review ? 'Request' : 'Result', null, false), ('Steps', task.current.length + (task.status == RunStatus.succeeded ? 0 : task.ahead.length), false), ('Files', files.length, false), ('Brief', null, false)],
          ),
          OfflineBar(savedAt: loaded.value?.savedAt),
        ],
      ),
      body: Pull(
        gap: 16,
        onRefresh: () => ref.refresh(taskProvider(widget.id).future),
        children: switch (tab) {
          0 => _result(task, waiting),
          1 => _steps(task),
          2 => [
            if (files.isEmpty) const Empty('No files yet') else UbCard(children: [for (final f in files) FileRow(f)]),
          ],
          _ => _brief(task),
        },
      ),
      bottom: switch (task.status) {
        RunStatus.waiting when waiting != null => DecideFooter(task, waiting, canDecide: canDecide, key: ValueKey(waiting.approvalId)),
        RunStatus.failed when canRun => Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (wrongLine != null) Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: wrongLine),
            Footer([
              Expanded(child: UbButton('Resume', look: Look.navy, busy: doing == 'resume', onTap: online ? when('resume', () => ref.read(actionsProvider).resume(task.id)) : null)),
            ]),
          ],
        ),
        _ => wrongLine == null ? null : Padding(padding: const EdgeInsets.fromLTRB(16, 0, 16, 24), child: wrongLine),
      },
    );
  }

  String? _word(Run t, Waiting? w, Me me) => switch (t.status) {
    RunStatus.waiting => switch (w?.kind) {
      WaitKind.question => '${stepLabel(w!.step.key)} asks',
      WaitKind.permission => 'Asks to use a tool',
      _ => waitingOn(t, me),
    },
    RunStatus.failed when t.failedAt != null => 'Failed at ${stepLabel(t.failedAt!.key)}',
    RunStatus.running when t.currentStep != null => stepLabel(t.currentStep!),
    RunStatus.queued when t.held => 'Waiting its turn',
    _ => null,
  };

  Future<void> _cancel(Run task) async {
    final sure = await confirm(
      context,
      title: 'Cancel this task?',
      body: 'It stops now and cannot be resumed. The ${money(task.cost)} already spent stays spent.',
      action: 'Cancel task',
      keep: 'Keep it',
    );
    if (sure) await run('cancel', () => ref.read(actionsProvider).cancel(task.id));
  }

  List<Widget> _result(Run task, Waiting? waiting) {
    if (waiting != null && waiting.kind == WaitKind.question) {
      final prompt = waiting.prompt ?? '';
      return [prompt.length < 120 && !prompt.contains('\n') ? Text(plain(prompt), style: Type.title) : Prose(prompt)];
    }
    if (waiting != null && waiting.kind == WaitKind.permission) {
      final asks = waiting.step.output;
      return [
        UbCard(
          children: [
            UbRow(icon: Ic.shield, iconColor: Hue.warn, title: waiting.step.node ?? stepLabel(waiting.step.key), sub: Text('A rule asks before this step runs', style: Type.small)),
          ],
        ),
        if (asks != null && asks.isNotEmpty) Prose(asks),
      ];
    }
    final made = waiting?.made;
    final text = made?.output ?? task.output;
    final files = made?.files ?? task.files;
    if ((text == null || text.isEmpty) && files.isEmpty) return const [Empty('Nothing made yet')];
    return [
      Row(
        children: [
          Text(made == null ? 'Result' : stepLabel(made.key), style: Type.section),
          if ((made?.attempt ?? 1) > 1) ...[const SizedBox(width: 8), Text('Try ${made!.attempt}', style: Type.mono.tint(Hue.muted))],
          const Spacer(),
          if (text != null && text.isNotEmpty) IconTap(Ic.copy, 'Copy', onTap: () => Clipboard.setData(ClipboardData(text: text))),
        ],
      ),
      if (text != null && text.isNotEmpty) Prose(text),
      if (files.isNotEmpty) UbCard(children: [for (final f in files) FileRow(f)]),
    ];
  }

  List<Widget> _steps(Run task) => [
    Column(
      spacing: 2,
      children: [
        for (final s in task.current) StepLine(s, onTap: () => context.push('/tasks/${task.id}/steps/${s.id}')),
        // A finished task's other steps are on branches it did not take.
        if (task.status != RunStatus.succeeded)
          for (final key in task.ahead) StepBar(Seg.todo, title: stepLabel(key), say: task.status.live ? 'Not run yet' : 'Not run'),
      ],
    ),
    if (task.error != null) UbCard(children: [Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: ErrorLine('Why it stopped', why: task.error))]),
  ];

  List<Widget> _brief(Run task) => [
    for (final MapEntry(:key, :value) in task.brief.entries)
      Column(crossAxisAlignment: CrossAxisAlignment.start, spacing: 4, children: [Text(stepLabel(key), style: Type.body), SelectableProse(value)]),
    UbCard(
      children: [
        Fact('Workflow', task.typeName),
        if (task.createdBy != null) Fact('Started by', task.createdBy!),
        Fact('Started', '${since(task.createdAt)}${since(task.createdAt).endsWith('min') || since(task.createdAt).endsWith('h') ? ' ago' : ''}'),
      ],
    ),
  ];
}

class Fact extends StatelessWidget {
  const Fact(this.name, this.value, {this.mono = false, super.key});
  final String name, value;
  final bool mono;
  @override
  Widget build(BuildContext context) => MergeSemantics(
    child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(name, style: Type.body),
          const SizedBox(width: 16),
          Expanded(child: Text(value, textAlign: TextAlign.right, style: mono ? Type.mono.tint(Hue.ink) : Type.body.tint(Hue.ink))),
        ],
      ),
    ),
  );
}

/// One step on the task's timeline, on a bar in the colour of where it stands.
class StepLine extends StatelessWidget {
  const StepLine(this.step, {required this.onTap, super.key});
  final RunStep step;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) {
    final (seg, word) = switch (step.status) {
      'succeeded' => (Seg.done, step.node),
      'running' => (Seg.run, step.progress.lastOrNull ?? step.node ?? 'Running'),
      'waiting' => (Seg.wait, step.question != null ? 'Asks a question' : step.permissionId != null ? 'Asks to use a tool' : step.deciderBusy ? 'Being checked' : step.kind == 'approval' ? 'Waiting for approval' : 'Waiting'),
      'failed' => (Seg.fail, 'Failed'),
      'cancelled' => (Seg.todo, 'Cancelled'),
      'skipped' => (Seg.todo, 'Skipped'),
      _ => (Seg.todo, 'Not run yet'),
    };
    return Tap(
      onTap: onTap,
      shrink: false,
      child: StepBar(
        seg,
        title: stepLabel(step.key),
        say: word ?? 'Done',
        right: seg == Seg.run ? const Loader(size: 16) : (seg == Seg.todo || step.kind == 'approval' ? null : Text(money(step.cost), style: Type.mono)),
        time: step.finishedAt != null && step.took != null ? duration(step.took!) : null,
      ),
    );
  }
}

class StepBar extends StatelessWidget {
  const StepBar(this.seg, {required this.title, required this.say, this.right, this.time, super.key});
  final Seg seg;
  final String title, say;
  final Widget? right;
  final String? time;
  @override
  Widget build(BuildContext context) => IntrinsicHeight(
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Container(width: 4, margin: const EdgeInsets.symmetric(vertical: 2), decoration: BoxDecoration(color: seg.color, borderRadius: BorderRadius.circular(2))),
        const SizedBox(width: 14),
        Expanded(
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 10),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: 2,
              children: [
                Row(
                  children: [
                    Expanded(child: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: Type.rowStrong.tint(seg == Seg.todo ? Hue.ink2 : Hue.ink))),
                    ?right,
                  ],
                ),
                Row(
                  children: [
                    Expanded(child: Text(say, maxLines: 1, overflow: TextOverflow.ellipsis, style: Type.small.tint(seg == Seg.wait ? Hue.warn : Hue.muted))),
                    if (time != null) Text(time!, style: Type.monoSmall),
                  ],
                ),
              ],
            ),
          ),
        ),
      ],
    ),
  );
}
