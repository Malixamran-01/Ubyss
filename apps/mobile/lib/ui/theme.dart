import 'package:flutter/widgets.dart';

/// Jet black and navy, as in docs/design/ui-redesign.md. Depth comes from surface steps and hairlines.
abstract final class Hue {
  static const deep = Color(0xFF070708);
  static const page = Color(0xFF0B0B0C);
  static const card = Color(0xFF111113);
  static const raised = Color(0xFF18181B);
  static const pressed = Color(0xFF242428);
  static const line = Color(0x14EDEDED);
  static const lineStrong = Color(0x24EDEDED);
  static const ink = Color(0xFFEDEDED);
  static const ink2 = Color(0xFFA1A1A6);
  static const muted = Color(0xFF85858B);
  static const navy = Color(0xFF1D3A8A);
  static const navyPressed = Color(0xFF24479F);
  static const selected = Color(0xFF0F1B3D);
  static const selectedLine = Color(0xFF22345F);
  static const link = Color(0xFF9DB4F0);
  static const chart = Color(0xFF3A62C8);
  static const good = Color(0xFF4CC38A);
  static const warn = Color(0xFFD9A441);
  static const bad = Color(0xFFEB6B66);
}

/// The one curve, and how long things take.
abstract final class Move {
  static const curve = Cubic(0.22, 1, 0.36, 1);
  static const press = Duration(milliseconds: 150);
  static const sheet = Duration(milliseconds: 300);
}

TextStyle _face(String family, double size, double line, int weight, Color color, double spacing) => TextStyle(
  inherit: false,
  fontFamily: family,
  fontSize: size,
  height: line / size,
  leadingDistribution: TextLeadingDistribution.even,
  fontWeight: FontWeight.values[weight ~/ 100 - 1],
  // Geist is one file with every weight in it, so the weight is an axis to set.
  fontVariations: [FontVariation.weight(weight.toDouble())],
  fontFeatures: family == 'GeistMono' ? const [FontFeature.tabularFigures()] : null,
  letterSpacing: spacing,
  color: color,
  textBaseline: TextBaseline.alphabetic,
  decoration: TextDecoration.none,
);

abstract final class Type {
  static final page = _face('Geist', 26, 36, 500, Hue.ink, -.52);
  static final title = _face('Geist', 20, 28, 500, Hue.ink, -.2);
  static final bar = _face('Geist', 17, 24, 500, Hue.ink, 0);
  static final section = _face('Geist', 15, 22, 500, Hue.ink, 0);
  static final row = _face('Geist', 15, 22, 400, Hue.ink, 0);
  static final rowStrong = _face('Geist', 15, 22, 500, Hue.ink, 0);
  static final reading = _face('Geist', 15, 24, 400, Hue.ink, 0);
  static final field = _face('Geist', 16, 24, 400, Hue.ink, 0);
  static final body = _face('Geist', 14, 20, 400, Hue.ink2, 0);
  static final small = _face('Geist', 13, 18, 400, Hue.muted, 0);
  static final button = _face('Geist', 15, 20, 500, Hue.ink, 0);
  static final buttonSmall = _face('Geist', 14, 20, 500, Hue.ink, 0);
  static final tab = _face('Geist', 11, 14, 500, Hue.muted, 0);
  static final mono = _face('GeistMono', 13, 18, 400, Hue.ink2, 0);
  static final monoSmall = _face('GeistMono', 12, 16, 400, Hue.muted, 0);
}

extension Tint on TextStyle {
  TextStyle tint(Color c) => copyWith(color: c);
}

/// Whether the phone asks for less motion.
bool still(BuildContext context) => MediaQuery.disableAnimationsOf(context);
