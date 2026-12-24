// Draws the app's icons from the mark in lib/ui/mascot.dart: flutter test tool/icons_test.dart
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter_test/flutter_test.dart';
import 'package:ubyss_mobile/ui/mascot.dart';

Future<void> draw(String path, int size, {double scale = 1, bool background = true}) async {
  final recorder = ui.PictureRecorder();
  final canvas = ui.Canvas(recorder);
  canvas.translate(size * (1 - scale) / 2, size * (1 - scale) / 2);
  const BrandPainter(rounded: false).copyWith(background: background).paint(canvas, ui.Size.square(size * scale));
  final image = await recorder.endRecording().toImage(size, size);
  final data = await image.toByteData(format: ui.ImageByteFormat.png);
  await File(path).create(recursive: true);
  await File(path).writeAsBytes(data!.buffer.asUint8List());
}

void main() {
  testWidgets('icons', (tester) async {
    await tester.runAsync(() async {
      const res = 'android/app/src/main/res';
      for (final (dir, px) in [('mdpi', 48), ('hdpi', 72), ('xhdpi', 96), ('xxhdpi', 144), ('xxxhdpi', 192)]) {
        await draw('$res/mipmap-$dir/ic_launcher.png', px);
        // The part of an adaptive icon every launcher shows is the middle two thirds.
        await draw('$res/mipmap-$dir/ic_launcher_foreground.png', px * 108 ~/ 48, scale: .62, background: false);
      }
      const ios = 'ios/Runner/Assets.xcassets/AppIcon.appiconset';
      for (final f in Directory(ios).listSync().whereType<File>()) {
        final m = RegExp(r'Icon-App-([\d.]+)x[\d.]+@(\d)x\.png$').firstMatch(f.path);
        if (m != null) await draw(f.path, (double.parse(m[1]!) * int.parse(m[2]!)).round());
      }
    });
  });
}
