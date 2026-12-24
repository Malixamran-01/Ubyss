import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:material_ui/material_ui.dart' show InputBorder, InputDecoration, Material, MaterialType, Scaffold, TextField;

import '../core/api/models.dart';
import 'format.dart';
import 'icon.dart';
import 'mascot.dart';
import 'theme.dart';

export 'icon.dart';
export 'mascot.dart';
export 'theme.dart';

/// Anything that can be pressed: at least 44 px to touch, a small give under the finger, and a name for
/// screen readers and switch control.
class Tap extends StatefulWidget {
  const Tap({required this.child, this.onTap, this.onLongPress, this.label, this.selected, this.toggled, this.radius = 8, this.color, this.pressed = Hue.pressed, this.shrink = true, super.key});
  final Widget child;
  final VoidCallback? onTap, onLongPress;
  final String? label;
  final bool? selected, toggled;
  final double radius;
  final Color? color;
  final Color pressed;
  final bool shrink;

  @override
  State<Tap> createState() => _TapState();
}

class _TapState extends State<Tap> {
  bool _down = false, _focus = false;
  void _set(bool v) {
    if (_down != v && mounted) setState(() => _down = v);
  }

  @override
  Widget build(BuildContext context) {
    final on = widget.onTap != null;
    final resting = widget.color ?? Hue.pressed.withValues(alpha: 0);
    return Semantics(
      // Each control is its own stop for a screen reader, never part of the card around it.
      container: true,
      button: widget.toggled == null,
      enabled: on,
      label: widget.label,
      selected: widget.selected,
      toggled: widget.toggled,
      excludeSemantics: widget.label != null,
      onTap: widget.label != null ? widget.onTap : null,
      child: FocusableActionDetector(
        enabled: on,
        onShowFocusHighlight: (v) => setState(() => _focus = v),
        actions: {
          ActivateIntent: CallbackAction<ActivateIntent>(onInvoke: (_) => widget.onTap?.call()),
        },
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: widget.onTap,
          onLongPress: widget.onLongPress,
          onTapDown: on ? (_) => _set(true) : null,
          onTapUp: on ? (_) => _set(false) : null,
          onTapCancel: on ? () => _set(false) : null,
          child: AnimatedScale(
            scale: _down && widget.shrink && !still(context) ? .98 : 1,
            duration: Move.press,
            curve: Move.curve,
            child: AnimatedContainer(
              duration: Move.press,
              curve: Move.curve,
              decoration: BoxDecoration(color: _down ? widget.pressed : resting, borderRadius: BorderRadius.circular(widget.radius)),
              foregroundDecoration: _focus ? BoxDecoration(border: Border.all(color: Hue.link, width: 2), borderRadius: BorderRadius.circular(widget.radius)) : null,
              child: widget.child,
            ),
          ),
        ),
      ),
    );
  }
}

enum Look { navy, ghost, plain, link, bad }

class UbButton extends StatelessWidget {
  const UbButton(this.text, {required this.onTap, this.look = Look.ghost, this.icon, this.small = false, this.busy = false, super.key});
  final String text;
  final VoidCallback? onTap;
  final Look look;
  final Ic? icon;
  final bool small, busy;

  @override
  Widget build(BuildContext context) {
    final off = onTap == null && !busy;
    final color = off
        ? Hue.muted
        : switch (look) {
            Look.navy => const Color(0xFFFFFFFF),
            Look.ghost => Hue.ink,
            Look.plain => Hue.ink2,
            Look.link => Hue.link,
            Look.bad => Hue.bad,
          };
    final boxed = look == Look.navy || look == Look.ghost;
    return Tap(
      onTap: busy ? null : onTap,
      label: busy ? '$text, working' : text,
      color: look == Look.navy && !off ? Hue.navy : (boxed ? Hue.raised : null),
      pressed: look == Look.navy ? Hue.navyPressed : Hue.pressed,
      child: Container(
        constraints: BoxConstraints(minHeight: small ? 44 : 48),
        padding: EdgeInsets.symmetric(horizontal: boxed ? 12 : 8),
        decoration: boxed ? BoxDecoration(border: Border.all(color: look == Look.navy && !off ? Hue.navy : Hue.lineStrong), borderRadius: BorderRadius.circular(8)) : null,
        child: Row(
          mainAxisSize: MainAxisSize.min,
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            if (busy) ...[Loader(size: 16, color: color), const SizedBox(width: 8)] else if (icon != null) ...[UbIcon(icon!, size: 18, color: color), const SizedBox(width: 8)],
            Flexible(
              // A label is never cut: very large text shrinks to fit its button instead.
              child: FittedBox(fit: BoxFit.scaleDown, child: Text(text, maxLines: 1, style: (small ? Type.buttonSmall : Type.button).tint(color))),
            ),
          ],
        ),
      ),
    );
  }
}

class IconTap extends StatelessWidget {
  const IconTap(this.icon, this.label, {required this.onTap, this.color = Hue.ink2, super.key});
  final Ic icon;
  final String label;
  final VoidCallback? onTap;
  final Color color;
  @override
  Widget build(BuildContext context) => Tap(
    onTap: onTap,
    label: label,
    child: SizedBox.square(dimension: 44, child: Center(child: UbIcon(icon, color: onTap == null ? Hue.muted : color))),
  );
}

/// A block of rows with hairlines between them.
class UbCard extends StatelessWidget {
  const UbCard({required this.children, this.color = Hue.card, super.key});
  final List<Widget> children;
  final Color color;
  @override
  Widget build(BuildContext context) => Container(
    clipBehavior: Clip.antiAlias,
    decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(12)),
    foregroundDecoration: BoxDecoration(border: Border.all(color: Hue.line), borderRadius: BorderRadius.circular(12)),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final (i, c) in children.indexed) ...[if (i > 0) const Hairline(), c],
      ],
    ),
  );
}

class Hairline extends StatelessWidget {
  const Hairline({super.key});
  @override
  Widget build(BuildContext context) => const ColoredBox(color: Hue.line, child: SizedBox(height: 1, width: double.infinity));
}

class UbRow extends StatelessWidget {
  const UbRow({required this.title, this.lead, this.icon, this.iconColor = Hue.ink2, this.sub, this.below, this.right, this.onTap, this.onLongPress, this.chevron = false, this.titleColor = Hue.ink, this.height = 60, this.selected, super.key});
  final String title;
  final Widget? lead, sub, below, right;
  final Ic? icon;
  final Color iconColor, titleColor;
  final VoidCallback? onTap, onLongPress;
  final bool chevron;
  final bool? selected;
  final double height;

  @override
  Widget build(BuildContext context) {
    final body = Container(
      constraints: BoxConstraints(minHeight: height),
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
      child: Row(
        crossAxisAlignment: below != null ? CrossAxisAlignment.start : CrossAxisAlignment.center,
        children: [
          if (lead != null || icon != null) ...[
            SizedBox(width: 24, height: 24, child: FittedBox(fit: BoxFit.scaleDown, child: lead ?? UbIcon(icon!, color: iconColor))),
            const SizedBox(width: 12),
          ],
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                // With a line below, what is on the right belongs to the title and the line below has the full width.
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(child: Text(title, maxLines: 2, overflow: TextOverflow.ellipsis, style: Type.row.tint(titleColor))),
                    if (right != null && below != null) Padding(padding: const EdgeInsets.only(left: 12, top: 3), child: right),
                  ],
                ),
                if (sub != null) Padding(padding: const EdgeInsets.only(top: 2), child: sub),
                ?below,
              ],
            ),
          ),
          if (right != null && below == null) ...[
            const SizedBox(width: 12),
            ConstrainedBox(
              constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * .45),
              child: FittedBox(fit: BoxFit.scaleDown, child: right),
            ),
          ],
          if (chevron) const Padding(padding: EdgeInsets.only(left: 8), child: UbIcon(Ic.right, size: 16, color: Hue.muted)),
        ],
      ),
    );
    if (onTap == null) return MergeSemantics(child: body);
    return Tap(onTap: onTap, onLongPress: onLongPress, selected: selected, radius: 0, shrink: false, pressed: Hue.raised, color: selected == true ? Hue.selected : null, child: body);
  }
}

class Section extends StatelessWidget {
  const Section(this.text, {this.count, this.right, super.key});
  final String text;
  final int? count;
  final Widget? right;
  @override
  Widget build(BuildContext context) => ConstrainedBox(
    constraints: const BoxConstraints(minHeight: 32),
    child: Row(
      children: [
        const SizedBox(width: 4),
        Semantics(header: true, child: Text(text, style: Type.section)),
        if (count != null) ...[const SizedBox(width: 8), Text('$count', style: Type.mono.tint(Hue.muted))],
        const Spacer(),
        ?right,
      ],
    ),
  );
}

/// A small line of figures and words: workspace, then what is going on.
class Meta extends StatelessWidget {
  const Meta(this.parts, {super.key});
  final List<Widget> parts;
  @override
  Widget build(BuildContext context) => Wrap(spacing: 10, runSpacing: 2, crossAxisAlignment: WrapCrossAlignment.center, children: parts);
}

/// Two things at the ends of a line, or one under the other when large text leaves no room for both.
class Ends extends StatelessWidget {
  const Ends(this.start, this.end, {super.key});
  final Widget start, end;
  @override
  Widget build(BuildContext context) => SizedBox(
    width: double.infinity,
    child: Wrap(alignment: WrapAlignment.spaceBetween, crossAxisAlignment: WrapCrossAlignment.center, spacing: 12, runSpacing: 4, children: [start, end]),
  );
}

class WorkspaceName extends StatelessWidget {
  const WorkspaceName(this.id, this.name, {this.avatar, this.size = 16, this.style, super.key});
  final String id, name;
  final String? avatar;
  final double size;
  final TextStyle? style;
  @override
  Widget build(BuildContext context) => Row(
    mainAxisSize: MainAxisSize.min,
    children: [
      WorkspaceAvatar(id: id, value: avatar, size: size),
      const SizedBox(width: 6),
      Flexible(child: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: style ?? Type.small)),
    ],
  );
}

enum Seg {
  done(Hue.chart),
  wait(Hue.warn),
  run(Hue.link),
  fail(Hue.bad),
  todo(Color(0x29EDEDED));

  const Seg(this.color);
  final Color color;
}

/// Steps done, then where the task stands now, then the rest.
List<Seg> railOf(Run t) {
  final total = t.stepsTotal < 1 ? 1 : t.stepsTotal;
  final done = t.stepsDone.clamp(0, total);
  if (t.status == RunStatus.succeeded) return List.filled(total, Seg.done);
  final now = switch (t.status) {
    RunStatus.waiting => Seg.wait,
    RunStatus.failed => Seg.fail,
    RunStatus.running || RunStatus.queued => Seg.run,
    _ => null,
  };
  return [for (var i = 0; i < total; i++) i < done ? Seg.done : (i == done && now != null ? now : Seg.todo)];
}

/// One short segment for each step of a task. In rows it stands in for a status; on a task it fills the width.
class StepRail extends StatelessWidget {
  const StepRail(this.segs, {this.full = false, super.key});
  final List<Seg> segs;
  final bool full;
  @override
  Widget build(BuildContext context) {
    final most = full ? 40 : 8;
    final shown = segs.length > most ? segs.sublist(segs.length - most) : segs;
    Widget seg(Seg s) => Container(
      width: full ? null : 14,
      height: 4,
      decoration: BoxDecoration(color: s.color, borderRadius: BorderRadius.circular(2)),
    );
    return Semantics(
      label: '${segs.where((s) => s == Seg.done).length} of ${segs.length} steps done',
      child: Row(
        mainAxisSize: full ? MainAxisSize.max : MainAxisSize.min,
        children: [
          for (final (i, s) in shown.indexed) ...[if (i > 0) const SizedBox(width: 2), full ? Expanded(child: seg(s)) : seg(s)],
        ],
      ),
    );
  }
}

class Meter extends StatelessWidget {
  const Meter(this.part, {super.key});
  final double part;
  @override
  Widget build(BuildContext context) => Semantics(
    label: '${(part * 100).round()}% used',
    child: ClipRRect(
      borderRadius: BorderRadius.circular(2),
      child: SizedBox(
        height: 4,
        child: ColoredBox(
          color: const Color(0x1AEDEDED),
          child: Align(
            alignment: Alignment.centerLeft,
            child: FractionallySizedBox(widthFactor: part.clamp(0.0, 1.0), heightFactor: 1, child: const ColoredBox(color: Hue.chart)),
          ),
        ),
      ),
    ),
  );
}

/// Where a task stands: a mark and a word, never a pill.
class StatusText extends StatelessWidget {
  const StatusText(this.status, {this.word, super.key});
  final RunStatus status;
  final String? word;
  @override
  Widget build(BuildContext context) {
    final (icon, color, text) = switch (status) {
      RunStatus.queued => (Ic.clock, Hue.muted, 'Starting'),
      RunStatus.running => (null, Hue.ink, 'Running'),
      RunStatus.waiting => (Ic.clock, Hue.warn, 'Waiting on a person'),
      RunStatus.succeeded => (Ic.result, Hue.good, 'Done'),
      RunStatus.failed => (Ic.problem, Hue.bad, 'Failed'),
      RunStatus.cancelled => (Ic.stop, Hue.muted, 'Cancelled'),
    };
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        if (icon == null) const Loader(size: 14) else UbIcon(icon, size: 16, color: color),
        const SizedBox(width: 6),
        Flexible(child: Text(word ?? text, maxLines: 1, overflow: TextOverflow.ellipsis, style: Type.small.tint(status == RunStatus.waiting ? Hue.warn : Hue.ink2))),
      ],
    );
  }
}

/// An error: a small red mark and a few words in the text colour. A longer reason opens from the chevron.
class ErrorLine extends StatefulWidget {
  const ErrorLine(this.word, {this.why, super.key});
  final String word;
  final String? why;
  @override
  State<ErrorLine> createState() => _ErrorLineState();
}

class _ErrorLineState extends State<ErrorLine> {
  bool _open = false;
  @override
  Widget build(BuildContext context) {
    final line = Padding(
      padding: const EdgeInsets.symmetric(vertical: 12),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Padding(padding: EdgeInsets.only(top: 2), child: UbIcon(Ic.problem, size: 16, color: Hue.bad)),
          const SizedBox(width: 8),
          Expanded(child: Text(widget.word, style: Type.body.tint(Hue.ink))),
          if (widget.why != null) AnimatedRotation(turns: _open ? .5 : 0, duration: Move.press, curve: Move.curve, child: UbIcon(Ic.down, size: 16, label: _open ? 'Hide the reason' : 'Show the reason')),
        ],
      ),
    );
    return Semantics(
      liveRegion: true,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          widget.why == null ? line : Tap(onTap: () => setState(() => _open = !_open), shrink: false, child: line),
          if (_open) Padding(padding: const EdgeInsets.fromLTRB(24, 0, 0, 12), child: Text(widget.why!, style: Type.body)),
        ],
      ),
    );
  }
}

class Empty extends StatelessWidget {
  const Empty(this.text, {super.key});
  final String text;
  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 40),
    child: Center(child: Text(text, style: Type.body.tint(Hue.muted), textAlign: TextAlign.center)),
  );
}

class UbField extends StatelessWidget {
  const UbField({required this.label, required this.controller, this.hint, this.lines = 1, this.type, this.autofocus = false, this.onChanged, this.onDone, this.capitals = true, super.key});
  final String label;
  final TextEditingController controller;
  final String? hint;
  final int lines;
  final TextInputType? type;
  final bool autofocus, capitals;
  final ValueChanged<String>? onChanged;
  final VoidCallback? onDone;
  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    mainAxisSize: MainAxisSize.min,
    children: [
      ExcludeSemantics(child: Text(label, style: Type.body)),
      const SizedBox(height: 6),
      Semantics(
        label: label,
        child: Material(
          type: MaterialType.transparency,
          child: TextField(
            controller: controller,
            autofocus: autofocus,
            minLines: lines,
            maxLines: lines == 1 ? 1 : lines + 4,
            keyboardType: type ?? (lines > 1 ? TextInputType.multiline : null),
            textCapitalization: capitals ? TextCapitalization.sentences : TextCapitalization.none,
            autocorrect: capitals,
            style: Type.field,
            cursorColor: Hue.link,
            onChanged: onChanged,
            onSubmitted: onDone == null ? null : (_) => onDone!(),
            decoration: InputDecoration(
              isDense: true,
              filled: true,
              fillColor: Hue.raised,
              hintText: hint,
              hintMaxLines: 2,
              hintStyle: Type.field.tint(Hue.muted),
              contentPadding: const EdgeInsets.all(12),
              border: _edge(Hue.lineStrong),
              enabledBorder: _edge(Hue.lineStrong),
              focusedBorder: _edge(Hue.link),
            ),
          ),
        ),
      ),
    ],
  );

  static InputBorder _edge(Color c) => _Edge(c);
}

/// An 8 px outline that keeps the text clear of it.
class _Edge extends InputBorder {
  const _Edge(this.color) : super(borderSide: BorderSide.none);
  final Color color;
  @override
  bool get isOutline => true;
  @override
  EdgeInsetsGeometry get dimensions => const EdgeInsets.all(1);
  @override
  _Edge copyWith({BorderSide? borderSide}) => this;
  @override
  _Edge scale(double t) => this;
  static RRect _r(Rect rect) => RRect.fromRectAndRadius(rect, const Radius.circular(8));
  @override
  Path getInnerPath(Rect rect, {TextDirection? textDirection}) => Path()..addRRect(_r(rect).deflate(1));
  @override
  Path getOuterPath(Rect rect, {TextDirection? textDirection}) => Path()..addRRect(_r(rect));
  @override
  void paint(Canvas canvas, Rect rect, {double? gapStart, double gapExtent = 0, double gapPercentage = 0, TextDirection? textDirection}) => canvas.drawRRect(
    _r(rect).deflate(.5),
    Paint()
      ..color = color
      ..style = PaintingStyle.stroke,
  );
}

/// The top of a main tab: a large title, clear of the phone's status area.
class BigTop extends StatelessWidget {
  const BigTop(this.title, {this.actions = const [], super.key});
  final String title;
  final List<Widget> actions;
  @override
  Widget build(BuildContext context) => SafeArea(
    bottom: false,
    child: Padding(
      padding: const EdgeInsets.fromLTRB(16, 8, 8, 4),
      child: Row(
        children: [
          const SizedBox(height: 44),
          Expanded(
            child: Semantics(header: true, child: Text(title, maxLines: 2, overflow: TextOverflow.ellipsis, style: Type.page)),
          ),
          ...actions,
        ],
      ),
    ),
  );
}

/// The top of a page opened from another: back, a small title, its actions.
class BackTop extends StatelessWidget {
  const BackTop({this.title, this.middle, this.actions = const [], super.key});
  final String? title;
  final Widget? middle;
  final List<Widget> actions;
  @override
  Widget build(BuildContext context) => SafeArea(
    bottom: false,
    child: Padding(
      padding: const EdgeInsets.fromLTRB(4, 8, 8, 0),
      child: Row(
        children: [
          IconTap(Ic.back, 'Back', onTap: () => Navigator.maybePop(context)),
          const SizedBox(width: 4),
          Expanded(
            child: middle ?? Semantics(header: true, child: Text(title ?? '', maxLines: 1, overflow: TextOverflow.ellipsis, style: Type.bar)),
          ),
          ...actions,
        ],
      ),
    ),
  );
}

/// The actions of a page, where the thumb is.
class Footer extends StatelessWidget {
  const Footer(this.children, {super.key});
  final List<Widget> children;
  @override
  Widget build(BuildContext context) => Container(
    decoration: const BoxDecoration(color: Hue.deep, border: Border(top: BorderSide(color: Hue.line))),
    child: SafeArea(
      top: false,
      minimum: const EdgeInsets.only(bottom: 12),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
        child: Row(spacing: 8, children: children),
      ),
    ),
  );
}

/// A page: its top, a body that scrolls on its own, and actions or nothing at the bottom.
class UbPage extends StatelessWidget {
  const UbPage({required this.top, required this.body, this.bottom, super.key});
  final Widget top, body;
  final Widget? bottom;
  @override
  Widget build(BuildContext context) => Scaffold(
    backgroundColor: Hue.page,
    body: AnnotatedRegion<SystemUiOverlayStyle>(
      value: const SystemUiOverlayStyle(
        statusBarColor: Color(0x00000000),
        statusBarIconBrightness: Brightness.light,
        statusBarBrightness: Brightness.dark,
        systemNavigationBarColor: Color(0x00000000),
        systemNavigationBarIconBrightness: Brightness.light,
      ),
      child: DefaultTextStyle(
        style: Type.row,
        child: Column(children: [top, Expanded(child: body), ?bottom]),
      ),
    ),
  );
}

/// A sheet over the page it came from, with a visible close. Resolves to what [builder] pops with.
Future<T?> showSheet<T>(BuildContext context, String title, WidgetBuilder builder) => Navigator.of(context, rootNavigator: true).push(_SheetRoute<T>(title, builder));

class _SheetRoute<T> extends PopupRoute<T> {
  _SheetRoute(this.title, this.builder);
  final String title;
  final WidgetBuilder builder;
  @override
  Color get barrierColor => const Color(0xA3000000);
  @override
  bool get barrierDismissible => true;
  @override
  String get barrierLabel => 'Close';
  @override
  Duration get transitionDuration => Move.sheet;
  @override
  Duration get reverseTransitionDuration => const Duration(milliseconds: 200);

  @override
  Widget buildPage(BuildContext context, Animation<double> animation, Animation<double> secondaryAnimation) => _Sheet(title: title, builder: builder);

  @override
  Widget buildTransitions(BuildContext context, Animation<double> animation, Animation<double> secondaryAnimation, Widget child) {
    if (still(context)) return FadeTransition(opacity: animation, child: child);
    return SlideTransition(
      position: Tween(begin: const Offset(0, 1), end: Offset.zero).animate(CurvedAnimation(parent: animation, curve: Move.curve, reverseCurve: Curves.easeIn)),
      child: child,
    );
  }
}

class _Sheet extends StatefulWidget {
  const _Sheet({required this.title, required this.builder});
  final String title;
  final WidgetBuilder builder;
  @override
  State<_Sheet> createState() => _SheetState();
}

class _SheetState extends State<_Sheet> {
  double _pull = 0;
  @override
  Widget build(BuildContext context) {
    final keyboard = MediaQuery.viewInsetsOf(context).bottom;
    final space = MediaQuery.sizeOf(context).height - MediaQuery.paddingOf(context).top - 24 - keyboard;
    return Padding(
      padding: EdgeInsets.only(bottom: keyboard),
      child: Align(
        alignment: Alignment.bottomCenter,
        child: Transform.translate(
          offset: Offset(0, _pull),
          child: Semantics(
            scopesRoute: true,
            namesRoute: true,
            explicitChildNodes: true,
            label: widget.title,
            child: Container(
              constraints: BoxConstraints(maxHeight: space, maxWidth: 560),
              width: double.infinity,
              clipBehavior: Clip.antiAlias,
              decoration: const BoxDecoration(color: Hue.card, borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
              foregroundDecoration: const BoxDecoration(borderRadius: BorderRadius.vertical(top: Radius.circular(16)), border: Border(top: BorderSide(color: Hue.lineStrong))),
              child: DefaultTextStyle(
                style: Type.row,
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    GestureDetector(
                      behavior: HitTestBehavior.opaque,
                      onVerticalDragUpdate: (d) => setState(() => _pull = (_pull + d.delta.dy).clamp(0, 600)),
                      onVerticalDragEnd: (d) {
                        if (_pull > 96 || d.velocity.pixelsPerSecond.dy > 700) {
                          Navigator.pop(context);
                        } else {
                          setState(() => _pull = 0);
                        }
                      },
                      child: Column(
                        children: [
                          const SizedBox(height: 8),
                          Container(width: 36, height: 4, decoration: BoxDecoration(color: const Color(0x33EDEDED), borderRadius: BorderRadius.circular(2))),
                          Padding(
                            padding: const EdgeInsets.fromLTRB(16, 4, 8, 4),
                            child: Row(
                              children: [
                                Expanded(child: Semantics(container: true, header: true, child: Text(widget.title, style: Type.bar))),
                                IconTap(Ic.close, 'Close', onTap: () => Navigator.pop(context)),
                              ],
                            ),
                          ),
                        ],
                      ),
                    ),
                    Flexible(child: widget.builder(context)),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// The body of a sheet: content that scrolls, then its actions.
class SheetBody extends StatelessWidget {
  const SheetBody({required this.children, this.actions = const [], this.gap = 16, super.key});
  final List<Widget> children, actions;
  final double gap;
  @override
  Widget build(BuildContext context) => Column(
    mainAxisSize: MainAxisSize.min,
    children: [
      Flexible(
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 16),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, spacing: gap, children: children),
        ),
      ),
      if (actions.isEmpty)
        SizedBox(height: MediaQuery.paddingOf(context).bottom)
      else
        Container(
          decoration: const BoxDecoration(border: Border(top: BorderSide(color: Hue.line))),
          child: SafeArea(
            top: false,
            minimum: const EdgeInsets.only(bottom: 12),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
              child: Row(spacing: 8, children: [for (final a in actions) Expanded(child: a)]),
            ),
          ),
        ),
    ],
  );
}

/// One choice from a few, as a sheet of rows.
Future<T?> pickOne<T>(BuildContext context, String title, List<(T, String, Widget?)> choices, {T? current}) => showSheet<T>(
  context,
  title,
  (context) => ListView(
    shrinkWrap: true,
    padding: EdgeInsets.only(bottom: 12 + MediaQuery.paddingOf(context).bottom),
    children: [
      for (final (value, text, lead) in choices)
        UbRow(
          title: text,
          lead: lead,
          height: 52,
          selected: value == current,
          right: value == current ? const UbIcon(Ic.check, size: 18, color: Hue.link) : null,
          onTap: () => Navigator.pop(context, value),
        ),
    ],
  ),
);

/// A question before something that cannot be taken back, saying what will happen.
Future<bool> confirm(BuildContext context, {required String title, required String body, required String action, String keep = 'Cancel', bool danger = true}) async =>
    await showSheet<bool>(
      context,
      title,
      (context) => SheetBody(
        actions: [UbButton(keep, onTap: () => Navigator.pop(context, false)), UbButton(action, look: danger ? Look.bad : Look.navy, onTap: () => Navigator.pop(context, true))],
        children: [Text(body, style: Type.reading.tint(Hue.ink2))],
      ),
    ) ??
    false;

/// "$0.41 of $1.00", the amount first.
class Spend extends StatelessWidget {
  const Spend(this.spent, this.budget, {this.size = 13, super.key});
  final double spent, budget;
  final double size;
  @override
  Widget build(BuildContext context) => Text.rich(
    TextSpan(
      children: [
        TextSpan(text: money(spent), style: Type.mono.copyWith(fontSize: size, color: Hue.ink)),
        if (budget > 0) TextSpan(text: ' of ${limit(budget)}', style: Type.mono.tint(Hue.muted)),
      ],
    ),
  );
}

/// Views of one page, side by side. More than fit scroll sideways.
class Tabs extends StatelessWidget {
  const Tabs({required this.tabs, required this.value, required this.onChanged, super.key});

  /// Each tab's name, its count when it has one, and whether that count is waiting for someone.
  final List<(String, int?, bool)> tabs;
  final int value;
  final ValueChanged<int> onChanged;
  @override
  Widget build(BuildContext context) => Container(
    width: double.infinity,
    margin: const EdgeInsets.only(bottom: 8),
    decoration: const BoxDecoration(border: Border(bottom: BorderSide(color: Hue.line))),
    child: LayoutBuilder(
      builder: (context, box) => SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 8),
        child: ConstrainedBox(
          constraints: BoxConstraints(minWidth: box.maxWidth - 16),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              for (final (i, (name, count, warn)) in tabs.indexed)
                Tap(
                  onTap: () => onChanged(i),
                  selected: i == value,
                  child: Container(
                    height: 44,
                    padding: const EdgeInsets.symmetric(horizontal: 10),
                    decoration: BoxDecoration(border: Border(bottom: BorderSide(width: 2, color: i == value ? Hue.chart : const Color(0x00000000)))),
                    child: Row(
                      children: [
                        Text(name, style: Type.buttonSmall.copyWith(color: i == value ? Hue.ink : Hue.ink2)),
                        if (count != null) ...[const SizedBox(width: 6), Text('$count', style: Type.monoSmall.tint(warn && count > 0 ? Hue.warn : Hue.muted))],
                      ],
                    ),
                  ),
                ),
            ],
          ),
        ),
      ),
    ),
  );
}

class Toggle extends StatelessWidget {
  const Toggle({required this.on, required this.label, required this.onChanged, super.key});
  final bool on;
  final String label;
  final ValueChanged<bool> onChanged;
  @override
  Widget build(BuildContext context) => Tap(
    label: label,
    toggled: on,
    onTap: () => onChanged(!on),
    child: SizedBox(
      width: 48,
      height: 44,
      child: Center(
        child: AnimatedContainer(
          duration: Move.press,
          curve: Move.curve,
          width: 44,
          height: 26,
          padding: const EdgeInsets.all(3),
          alignment: on ? Alignment.centerRight : Alignment.centerLeft,
          decoration: BoxDecoration(color: on ? Hue.chart : const Color(0x33EDEDED), borderRadius: BorderRadius.circular(13)),
          child: Container(width: 20, height: 20, decoration: const BoxDecoration(color: Color(0xFFFFFFFF), shape: BoxShape.circle)),
        ),
      ),
    ),
  );
}

/// A month to pick a day from. Resolves to the day as YYYY-MM-DD.
class DaySheet extends StatefulWidget {
  const DaySheet({this.initial, super.key});
  final DateTime? initial;
  @override
  State<DaySheet> createState() => _DaySheetState();
}

class _DaySheetState extends State<DaySheet> {
  static const _names = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  late final DateTime _start = widget.initial ?? DateTime.now();
  late DateTime _month = DateTime(_start.year, _start.month);

  static String _text(DateTime d) => '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

  @override
  Widget build(BuildContext context) {
    final lead = _month.weekday - 1;
    final days = DateTime(_month.year, _month.month + 1, 0).day;
    final today = _text(DateTime.now()), chosen = widget.initial == null ? null : _text(widget.initial!);
    return SheetBody(
      gap: 8,
      children: [
        Row(
          children: [
            Transform.flip(flipX: true, child: IconTap(Ic.right, 'Month before', onTap: () => setState(() => _month = DateTime(_month.year, _month.month - 1)))),
            Expanded(child: Text('${_names[_month.month - 1]} ${_month.year}', textAlign: TextAlign.center, style: Type.section)),
            IconTap(Ic.right, 'Month after', onTap: () => setState(() => _month = DateTime(_month.year, _month.month + 1))),
          ],
        ),
        GridView.count(
          crossAxisCount: 7,
          padding: EdgeInsets.zero,
          shrinkWrap: true,
          physics: const NeverScrollableScrollPhysics(),
          children: [
            for (final d in const ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']) Center(child: Text(d, style: Type.monoSmall)),
            for (var i = 0; i < lead; i++) const SizedBox.shrink(),
            for (var d = 1; d <= days; d++)
              if (_text(DateTime(_month.year, _month.month, d)) case final day)
                Tap(
                  onTap: () => Navigator.pop(context, day),
                  selected: day == chosen,
                  label: '$d ${_names[_month.month - 1]}',
                  color: day == chosen ? Hue.navy : null,
                  child: Center(child: Text('$d', style: Type.mono.copyWith(fontSize: 14, color: day == today ? Hue.link : Hue.ink))),
                ),
          ],
        ),
      ],
    );
  }
}
