import 'package:flutter/widgets.dart';
import 'package:flutter_svg/flutter_svg.dart';

import 'icon_data.dart';
import 'theme.dart';

export 'icon_data.dart';

/// One of the app's own icons, the same drawing as on the web. Give [label] when it stands alone.
class UbIcon extends StatelessWidget {
  const UbIcon(this.icon, {this.size = 20, this.color = Hue.ink2, this.label, super.key});
  final Ic icon;
  final double size;
  final Color color;
  final String? label;

  static final _drawn = <(Ic, bool, Color), String>{};

  static String _hex(Color c) => '#${(c.toARGB32() & 0xFFFFFF).toRadixString(16).padLeft(6, '0')}';

  @override
  Widget build(BuildContext context) {
    final small = size < 17;
    final svg = _drawn.putIfAbsent((icon, small, color), () {
      final body = icon.body
          .replaceAll('@ink', _hex(color))
          .replaceAll('@mix', _hex(Color.lerp(color, Hue.link, .32)!))
          .replaceAll('@accent', _hex(Hue.link));
      final paint = icon.filled
          ? 'fill="${_hex(color)}"'
          : 'fill="none" stroke="${_hex(color)}" stroke-width="${small ? 2 : 1.75}" stroke-linecap="round" stroke-linejoin="round"';
      return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="${icon.box}" $paint>$body</svg>';
    });
    return SvgPicture.string(svg, width: size, height: size, semanticsLabel: label, excludeFromSemantics: label == null);
  }
}

/// A workspace's face: a picked drawing, or one chosen by its id the same way the web app does.
class WorkspaceAvatar extends StatelessWidget {
  const WorkspaceAvatar({required this.id, this.value, this.size = 20, super.key});
  final String id;
  final String? value;
  final double size;

  static const _count = 48;
  static String fallback(String id) {
    var hash = 0;
    for (final c in id.codeUnits) {
      hash = (hash * 31 + c) & 0xFFFFFFFF;
    }
    return '${hash % _count + 1}'.padLeft(2, '0');
  }

  @override
  Widget build(BuildContext context) {
    final own = value;
    final name = own != null && RegExp(r'^(0[1-9]|[1-3]\d|4[0-8])$').hasMatch(own) ? own : fallback(id);
    return SvgPicture.asset('assets/avatars/$name.svg', width: size, height: size, excludeFromSemantics: true);
  }
}
