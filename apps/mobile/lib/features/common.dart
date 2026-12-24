import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/api/api.dart';
import '../core/api/data.dart';
import '../core/api/models.dart';
import '../core/session/session.dart';
import '../ui/format.dart';
import '../ui/parts.dart';

/// What went wrong, in Ubyss's words when it gave some: a short line, and the reason behind it.
(String, String?) wordsOf(Object error) => switch (error) {
  ApiException(:final title, :final detail) => (title, detail == title ? null : detail),
  FormatException(:final message) => (message, null),
  _ => ('$error', null),
};

class Problem extends StatelessWidget {
  const Problem(this.error, {this.onRetry, super.key});
  final Object error;
  final VoidCallback? onRetry;
  @override
  Widget build(BuildContext context) {
    final (word, why) = wordsOf(error);
    return Padding(
      padding: const EdgeInsets.all(16),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [ErrorLine(word, why: why), if (onRetry != null) UbButton('Try again', small: true, onTap: onRetry)],
      ),
    );
  }
}

/// Shows what was read, keeps showing it while it is read again, and only then the mascot or the problem.
class Loading<T> extends StatelessWidget {
  const Loading(this.value, {required this.label, required this.child, this.onRetry, this.motion = Motion.curious, super.key});
  final AsyncValue<T> value;
  final String label;
  final Motion motion;
  final VoidCallback? onRetry;
  final Widget Function(T value) child;
  @override
  Widget build(BuildContext context) {
    if (value.hasValue) return child(value.requireValue);
    if (value.hasError && !value.isLoading) return Problem(value.error!, onRetry: onRetry);
    return LoadingScreen(label: label, motion: motion);
  }
}

/// Says that the phone cannot reach Ubyss, and how old what is shown is.
class OfflineBar extends ConsumerWidget {
  const OfflineBar({this.savedAt, super.key});
  final DateTime? savedAt;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (savedAt == null && ref.watch(reachableProvider)) return const SizedBox.shrink();
    final computer = ref.watch(serversProvider).value?.current?.address.isComputer ?? false;
    final when = savedAt == null ? '' : ', last updated ${_clock(savedAt!)}';
    return Semantics(
      liveRegion: true,
      child: Container(
        margin: const EdgeInsets.fromLTRB(16, 4, 16, 8),
        padding: const EdgeInsets.fromLTRB(12, 0, 0, 0),
        constraints: const BoxConstraints(minHeight: 46),
        decoration: BoxDecoration(color: Hue.card, border: Border.all(color: Hue.line), borderRadius: BorderRadius.circular(8)),
        child: Row(
          children: [
            const UbIcon(Ic.cloud, size: 16),
            const SizedBox(width: 8),
            Expanded(child: Text('${computer ? "Can't reach your computer" : 'No connection'}$when', style: Type.body.tint(Hue.ink))),
            IconTap(Ic.refresh, 'Try again', onTap: () {
              ref.read(sessionProvider).value?.api.connection.forget();
              refreshAll(ref.invalidate);
            }),
          ],
        ),
      ),
    );
  }

  static String _clock(DateTime at) {
    final h = at.hour % 12 == 0 ? 12 : at.hour % 12;
    final time = '$h:${at.minute.toString().padLeft(2, '0')} ${at.hour < 12 ? 'AM' : 'PM'}';
    return daysBefore(at, DateTime.now()) == 0 ? time : '${since(at)} $time';
  }
}

/// A list that scrolls on its own, is read again when pulled down, and asks for more as its end comes near.
class Pull extends StatefulWidget {
  const Pull({required this.onRefresh, required this.children, this.onEnd, this.gap = 12, super.key});
  final Future<void> Function() onRefresh;
  final VoidCallback? onEnd;
  final List<Widget> children;
  final double gap;
  @override
  State<Pull> createState() => _PullState();
}

class _PullState extends State<Pull> {
  double _pull = 0;
  bool _busy = false;
  static const _far = 72.0;

  Future<void> _refresh() async {
    setState(() => _busy = true);
    try {
      await widget.onRefresh();
    } on Object {
      // The list itself says what went wrong.
    }
    if (mounted) setState(() => _busy = false);
  }

  bool _onScroll(ScrollNotification n) {
    if (n.depth != 0) return false;
    if (n.metrics.extentAfter < 400) widget.onEnd?.call();
    final over = n.metrics.pixels < 0 ? -n.metrics.pixels : 0.0;
    if (over != _pull) setState(() => _pull = over);
    if (n is ScrollUpdateNotification && n.dragDetails == null && _wasDragging && over > _far && !_busy) _refresh();
    _wasDragging = n is ScrollUpdateNotification && n.dragDetails != null;
    return false;
  }

  bool _wasDragging = false;

  @override
  Widget build(BuildContext context) => Stack(
    children: [
      NotificationListener<ScrollNotification>(
        onNotification: _onScroll,
        child: ListView.separated(
          physics: const AlwaysScrollableScrollPhysics(parent: BouncingScrollPhysics()),
          padding: EdgeInsets.fromLTRB(16, _busy ? 44 : 4, 16, 24),
          itemCount: widget.children.length,
          separatorBuilder: (_, _) => SizedBox(height: widget.gap),
          itemBuilder: (_, i) => widget.children[i],
        ),
      ),
      if (_busy || _pull > 24)
        Positioned(
          top: 10,
          left: 0,
          right: 0,
          child: Center(
            child: Opacity(
              opacity: _busy ? 1 : ((_pull - 24) / (_far - 24)).clamp(0, 1),
              child: Loader(size: 24, label: _busy ? 'Refreshing' : null),
            ),
          ),
        ),
    ],
  );
}

/// Does something that needs the server, once at a time, and keeps what went wrong to show beside the button.
mixin Doing<T extends ConsumerStatefulWidget> on ConsumerState<T> {
  String? doing;
  Object? wrong;

  Future<bool> run(String what, Future<void> Function() work) async {
    if (doing != null) return false;
    setState(() {
      doing = what;
      wrong = null;
    });
    try {
      await work();
      return true;
    } on Exception catch (e) {
      if (mounted) setState(() => wrong = e);
      return false;
    } finally {
      if (mounted) setState(() => doing = null);
    }
  }

  /// Runs [work], or null while something is already being done.
  VoidCallback? when(String what, Future<void> Function() work) => doing != null && doing != what ? null : () => run(what, work);

  Widget? get wrongLine => wrong == null ? null : ErrorLine(wordsOf(wrong!).$1, why: wordsOf(wrong!).$2);
}

/// "Waiting on you" or "Waiting on Ana Ruiz": who a task is for.
String waitingOn(Run t, Me me) => t.createdById == null || t.createdById == me.id ? 'Waiting on you' : 'Waiting on ${t.createdBy}';

/// One task in a list: where it stands, its steps and what it has cost.
class TaskRow extends ConsumerWidget {
  const TaskRow(this.task, {required this.onTap, this.workspace = true, super.key});
  final Run task;
  final VoidCallback onTap;
  final bool workspace;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final me = ref.watch(sessionProvider).value?.me;
    final step = task.currentStep == null ? null : stepLabel(task.currentStep!);
    final say = switch (task.status) {
      RunStatus.waiting => me == null ? 'Waiting' : waitingOn(task, me),
      RunStatus.running => step ?? 'Running',
      RunStatus.queued => task.held ? 'Waiting its turn' : 'Starting',
      RunStatus.failed => step == null ? 'Failed' : 'Failed at $step',
      RunStatus.cancelled => 'Cancelled',
      RunStatus.succeeded => task.typeName,
    };
    final (icon, color) = switch (task.status) {
      RunStatus.waiting => (Ic.clock, Hue.warn),
      RunStatus.succeeded => (Ic.result, Hue.good),
      RunStatus.failed => (Ic.problem, Hue.bad),
      RunStatus.cancelled => (Ic.stop, Hue.muted),
      RunStatus.queued => (Ic.clock, Hue.muted),
      RunStatus.running => (null, Hue.ink),
    };
    return UbRow(
      title: task.title,
      onTap: onTap,
      lead: icon == null ? const Loader(size: 18) : UbIcon(icon, color: color),
      right: Text(since(task.finishedAt ?? task.createdAt), style: Type.monoSmall),
      sub: Meta([
        if (workspace) WorkspaceName(task.workspaceId, task.workspaceName, avatar: ref.watch(avatarProvider(task.workspaceId))),
        Text(say, maxLines: 1, overflow: TextOverflow.ellipsis, style: Type.small),
      ]),
      below: Padding(
        padding: const EdgeInsets.only(top: 8),
        child: Ends(
          Row(
            mainAxisSize: MainAxisSize.min,
            spacing: 8,
            children: [StepRail(railOf(task)), if (task.status.live) Text('${task.stepsDone}/${task.stepsTotal}', style: Type.monoSmall)],
          ),
          Text(money(task.cost), style: Type.mono),
        ),
      ),
    );
  }
}
