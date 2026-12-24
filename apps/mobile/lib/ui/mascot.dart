import 'dart:math';

import 'package:flutter/scheduler.dart';
import 'package:flutter/widgets.dart';

import 'theme.dart';

/// What the mascot does while a page loads.
enum Motion {
  /// Three dots rise above its head.
  thinking(2000),

  /// It looks about.
  curious(1800),

  /// It ducks below a line and comes back.
  peek(2400);

  const Motion(this.ms);
  final int ms;
}

double _ease(double x) => .5 - .5 * cos(pi * x.clamp(0.0, 1.0));

/// The Ubyss mascot, the only sign that something is running or loading. Small, it nods beside text; from
/// 28 px up it plays a scene. It stands still when the phone asks for less motion.
class Loader extends StatefulWidget {
  const Loader({this.size = 16, this.motion = Motion.curious, this.color = Hue.ink, this.label, super.key});
  final double size;
  final Motion motion;
  final Color color;
  final String? label;

  @override
  State<Loader> createState() => _LoaderState();
}

class _LoaderState extends State<Loader> with SingleTickerProviderStateMixin {
  late final Ticker _ticker;
  final _t = ValueNotifier<double>(0);
  bool get _mini => widget.size < 28;

  @override
  void initState() {
    super.initState();
    _ticker = createTicker((at) => _t.value = at.inMilliseconds / (_mini ? 1400 : widget.motion.ms) % 1);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (still(context)) {
      _ticker.stop();
      _t.value = 0;
    } else if (!_ticker.isActive) {
      _ticker.start();
    }
  }

  @override
  void dispose() {
    _ticker.dispose();
    _t.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Semantics(
    label: widget.label,
    child: RepaintBoundary(
      child: CustomPaint(size: Size.square(widget.size), painter: _MascotPainter(_t, _mini ? null : widget.motion, widget.color)),
    ),
  );
}

class _MascotPainter extends CustomPainter {
  _MascotPainter(this.t, this.motion, this.color) : super(repaint: t);
  final ValueNotifier<double> t;
  final Motion? motion;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    // The eyes are cut out of the drawing, so whatever it stands on shows through.
    canvas.saveLayer(Offset.zero & size, Paint());
    final v = t.value, s = sin(v * 2 * pi);
    double step(double a, double b) => _ease((v - a) / (b - a));
    double pulse(double a, double b, double d) => step(a, b) - step(b, d);

    if (motion == null) {
      canvas.scale(size.width / 112);
      canvas.translate(-4, -28);
      final nod = _ease(v < .5 ? v * 2 : 2 - v * 2);
      _turn(canvas, 9 * nod, 60, 80);
      canvas.translate(0, -2 * nod);
      _body(canvas, 8, 0, 0, 1);
    } else {
      canvas.scale(size.width / 172);
      canvas.translate(26, 4);
      var y = 0.0, x = 0.0, tilt = 0.0, ex = 0.0, ey = 0.0, blink = 1 - .94 * pulse(.65, .69, .74);
      switch (motion!) {
        case Motion.thinking:
          ey = -5;
          ex = -9 + 5 * s;
          tilt = 3 * s;
        case Motion.curious:
          ex = -19 * (step(.06, .21) - step(.34, .5)) + 3 * pulse(.45, .56, .67);
          ey = -10 * pulse(.65, .79, .99);
          blink = 1 - .97 * pulse(.28, .33, .39);
          tilt = -6 * pulse(.08, .26, .48);
        case Motion.peek:
          y = -15 + 110 * (step(.48, .66) - step(.76, .94)) - 9 * pulse(.85, .94, 1);
          x = 2 + 6 * s;
          tilt = 7 * s;
          ex = -18 * (step(.1, .21) - step(.28, .41));
          blink = 1 - .98 * pulse(.35, .39, .43);
      }
      canvas.save();
      canvas.translate(x, y);
      _turn(canvas, tilt, 50, 98);
      _body(canvas, 6, ex, ey, blink);
      canvas.restore();
      if (motion == Motion.thinking) {
        for (var j = 0; j < 3; j++) {
          final p = max(0.0, sin((v - j * .14) * 2 * pi));
          canvas.drawCircle(Offset(31 + j * 16, 28 - 7 * p), 4.7, Paint()..color = color.withValues(alpha: .4 + .6 * p));
        }
      }
      if (motion == Motion.peek) {
        canvas.drawRect(const Rect.fromLTWH(-30, 110, 185, 90), Paint()..blendMode = BlendMode.clear);
        _line(canvas, const Offset(-2, 112), const Offset(122, 112), 4, 1);
        _line(canvas, const Offset(19, 122), const Offset(54, 122), 2, .46);
        _line(canvas, const Offset(63, 122), const Offset(72, 122), 2, .46);
      }
    }
    canvas.restore();
  }

  void _line(Canvas c, Offset a, Offset b, double w, double alpha) => c.drawLine(
    a,
    b,
    Paint()
      ..color = color.withValues(alpha: alpha)
      ..strokeWidth = w
      ..strokeCap = StrokeCap.round,
  );

  void _turn(Canvas c, double degrees, double x, double y) {
    c
      ..translate(x, y)
      ..rotate(degrees * pi / 180)
      ..translate(-x, -y);
  }

  void _body(Canvas c, double line, double ex, double ey, double blink) {
    final stroke = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = line
      ..strokeCap = StrokeCap.round;
    c
      ..drawPath(
        Path()
          ..moveTo(80, 94)
          ..quadraticBezierTo(100, 94, 100, 76)
          ..lineTo(100, 58),
        stroke,
      )
      ..drawCircle(const Offset(100, 45), 10, stroke);
    c.save();
    // Flat at the feet, like the drawing on the web.
    c.clipRect(const Rect.fromLTRB(-40, -40, 160, 120));
    c.drawOval(Rect.fromCenter(center: const Offset(50, 102), width: 80, height: 96), Paint()..color = color);
    c.restore();
    c.save();
    c.translate(ex, ey);
    _turn(c, -18, 64, 82);
    final hole = Paint()..blendMode = BlendMode.clear;
    for (final x in const [55.0, 70.0]) {
      c.drawRRect(RRect.fromRectAndRadius(Rect.fromCenter(center: Offset(x + 4.5, 80.5), width: 9, height: 21 * blink), const Radius.circular(4.5)), hole);
    }
    c.restore();
  }

  @override
  bool shouldRepaint(_MascotPainter old) => old.motion != motion || old.color != color;
}

/// The mark: the mascot on navy, as on the app's icon.
class BrandMark extends StatelessWidget {
  const BrandMark({this.size = 40, super.key});
  final double size;
  @override
  Widget build(BuildContext context) => CustomPaint(size: Size.square(size), painter: const BrandPainter());
}

class BrandPainter extends CustomPainter {
  const BrandPainter({this.rounded = true, this.background = true});

  /// Off for icons, whose corners the phone cuts itself.
  final bool rounded;
  final bool background;
  BrandPainter copyWith({bool? background}) => BrandPainter(rounded: rounded, background: background ?? this.background);

  @override
  void paint(Canvas canvas, Size size) {
    canvas.scale(size.width / 120);
    canvas.clipRRect(RRect.fromRectAndRadius(const Rect.fromLTWH(0, 0, 120, 120), Radius.circular(rounded ? 26 : 0)));
    if (background) canvas.drawRect(const Rect.fromLTWH(0, 0, 120, 120), Paint()..color = Hue.navy);
    const cream = Color(0xFFFFF4DE);
    final stroke = Paint()
      ..color = cream
      ..style = PaintingStyle.stroke
      ..strokeWidth = 6
      ..strokeCap = StrokeCap.round;
    canvas
      ..drawPath(
        Path()
          ..moveTo(80, 94)
          ..quadraticBezierTo(100, 94, 100, 76)
          ..lineTo(100, 58),
        stroke,
      )
      ..drawCircle(const Offset(100, 45), 10, stroke)
      ..drawOval(Rect.fromCenter(center: const Offset(50, 102), width: 80, height: 96), Paint()..color = const Color(0xFF101014))
      ..translate(64, 82)
      ..rotate(-18 * pi / 180)
      ..translate(-64, -82);
    for (final x in const [55.0, 70.0]) {
      canvas.drawRRect(RRect.fromRectAndRadius(Rect.fromLTWH(x, 70, 9, 21), const Radius.circular(4.5)), Paint()..color = cream);
    }
  }

  @override
  bool shouldRepaint(BrandPainter old) => false;
}

/// A whole page or panel waiting for its content. Quick loads never show it.
class LoadingScreen extends StatefulWidget {
  const LoadingScreen({required this.label, this.motion = Motion.curious, super.key});
  final String label;
  final Motion motion;
  @override
  State<LoadingScreen> createState() => _LoadingScreenState();
}

class _LoadingScreenState extends State<LoadingScreen> {
  bool _shown = false;
  @override
  void initState() {
    super.initState();
    Future.delayed(const Duration(milliseconds: 160), () {
      if (mounted) setState(() => _shown = true);
    });
  }

  @override
  Widget build(BuildContext context) => Center(
    child: _shown
        ? FittedBox(
            fit: BoxFit.scaleDown,
            child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [Loader(size: 80, motion: widget.motion), const SizedBox(height: 12), Text(widget.label, style: Type.body)],
            ),
          )
        : Semantics(label: widget.label),
  );
}
