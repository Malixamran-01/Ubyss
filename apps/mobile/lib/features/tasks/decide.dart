import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/data.dart';
import '../../core/api/models.dart';
import '../../core/session/session.dart';
import '../../ui/parts.dart';
import '../common.dart';

/// Words typed and not sent yet, by what they answer, so closing a sheet by accident loses nothing.
final _drafts = <String, String>{};

/// Asks what should change and sends the result back. True once it was sent.
Future<bool> askForChanges(BuildContext context, String approvalId, String? taskId) async =>
    await showSheet<bool>(context, 'Ask for changes', (_) => _ChangesSheet(approvalId, taskId)) ?? false;

class _ChangesSheet extends ConsumerStatefulWidget {
  const _ChangesSheet(this.approvalId, this.taskId);
  final String approvalId;
  final String? taskId;
  @override
  ConsumerState<_ChangesSheet> createState() => _ChangesSheetState();
}

class _ChangesSheetState extends ConsumerState<_ChangesSheet> with Doing {
  late final _note = TextEditingController(text: _drafts[widget.approvalId]);
  @override
  void dispose() {
    _note.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    final sent = await run('send', () => ref.read(actionsProvider).decide(widget.approvalId, 'changes', note: _note.text.trim(), taskId: widget.taskId));
    if (!sent) return;
    _drafts.remove(widget.approvalId);
    if (mounted) Navigator.pop(context, true);
  }

  @override
  Widget build(BuildContext context) => SheetBody(
    actions: [UbButton('Send back', look: Look.navy, busy: doing != null, onTap: _note.text.trim().isEmpty ? null : _send)],
    children: [
      UbField(
        label: 'What should change',
        controller: _note,
        lines: 4,
        autofocus: true,
        onChanged: (v) => setState(() => _drafts[widget.approvalId] = v),
      ),
      ?wrongLine,
    ],
  );
}

/// What a waiting task can be told, under the thumb: judge a result, answer a question, allow a tool.
class DecideFooter extends ConsumerStatefulWidget {
  const DecideFooter(this.task, this.waiting, {required this.canDecide, super.key});
  final Run task;
  final Waiting waiting;
  final bool canDecide;
  @override
  ConsumerState<DecideFooter> createState() => _DecideFooterState();
}

class _DecideFooterState extends ConsumerState<DecideFooter> with Doing {
  late final _answer = TextEditingController(text: _drafts[widget.waiting.approvalId]);
  @override
  void dispose() {
    _answer.dispose();
    super.dispose();
  }

  Future<void> _tell(String decision, {String? note}) =>
      ref.read(actionsProvider).decide(widget.waiting.approvalId, decision, note: note, taskId: widget.task.id);

  Future<void> _refuse(String title, String body, String action) async {
    if (await confirm(context, title: title, body: body, action: action, keep: 'Go back')) await run('reject', () => _tell('reject'));
  }

  @override
  Widget build(BuildContext context) {
    final kind = widget.waiting.kind;
    if (!widget.canDecide) {
      return Footer([
        Expanded(
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 12),
            child: Text(kind == WaitKind.question ? 'Waiting for someone who can answer in this workspace' : 'Waiting for someone who can approve in this workspace', style: Type.body),
          ),
        ),
      ]);
    }
    final online = ref.watch(reachableProvider);
    VoidCallback? can(VoidCallback? f) => online ? f : null;
    final buttons = switch (kind) {
      WaitKind.review => [
        IconTap(
          Ic.close,
          'Reject',
          onTap: can(when('reject', () async {
            if (await confirm(context, title: 'Reject this result?', body: 'The task stops here. To get a better result instead, ask for changes.', action: 'Reject', keep: 'Go back')) await _tell('reject');
          })),
        ),
        Expanded(child: UbButton('Changes', onTap: can(doing == null ? () => askForChanges(context, widget.waiting.approvalId, widget.task.id) : null))),
        Expanded(child: UbButton('Approve', look: Look.navy, busy: doing == 'approve', onTap: can(when('approve', () => _tell('approve'))))),
      ],
      WaitKind.permission => [
        Expanded(
          child: UbButton(
            "Don't allow",
            onTap: can(doing == null ? () => _refuse("Don't allow it?", 'This step fails, and the task stops unless a step catches the failure.', "Don't allow") : null),
          ),
        ),
        Expanded(child: UbButton('Allow', look: Look.navy, busy: doing == 'approve', onTap: can(when('approve', () => _tell('approve'))))),
      ],
      WaitKind.question => [
        IconTap(
          Ic.stop,
          'Stop the agent',
          onTap: can(doing == null ? () => _refuse('Stop the agent instead of answering?', 'The step fails, and the task stops unless a step catches the failure.', 'Stop the agent') : null),
        ),
        Expanded(
          child: UbButton(
            'Send answer',
            look: Look.navy,
            busy: doing == 'answer',
            onTap: _answer.text.trim().isEmpty
                ? null
                : can(when('answer', () async {
                    await _tell('approve', note: _answer.text.trim());
                    _drafts.remove(widget.waiting.approvalId);
                  })),
          ),
        ),
      ],
    };
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        if (kind == WaitKind.question)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
            child: UbField(label: 'Your answer', controller: _answer, lines: 2, onChanged: (v) => setState(() => _drafts[widget.waiting.approvalId] = v)),
          ),
        if (wrongLine != null) Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: wrongLine),
        Footer(buttons),
      ],
    );
  }
}
