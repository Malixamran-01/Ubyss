// Draws the real app, paired with tool/test-server.mjs, to PNG files:
//   flutter test tool/screens_test.dart --dart-define=OUT=<folder>
import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:ubyss_mobile/app.dart';
import 'package:ubyss_mobile/core/link/server_link.dart';
import 'package:ubyss_mobile/core/session/session.dart';

class MemoryVault implements Vault {
  final kept = <String, String>{};
  @override
  Future<String?> read(String key) async => kept[key];
  @override
  Future<void> write(String key, String? value) async => value == null ? kept.remove(key) : kept[key] = value;
}

const out = String.fromEnvironment('OUT', defaultValue: 'build/screens');
const textScale = String.fromEnvironment('TEXT', defaultValue: '1');

void main() {
  testWidgets('screens', (tester) async {
    HttpOverrides.global = null;
    tester.view
      ..physicalSize = const Size(780, 1688)
      ..devicePixelRatio = 2
      ..padding = const FakeViewPadding(top: 88, bottom: 40);
    tester.platformDispatcher.textScaleFactorTestValue = double.parse(textScale);
    final shot = GlobalKey();
    final cache = Directory.systemTemp.createTempSync('ubyss-screens');
    final vault = MemoryVault();
    var n = 0;

    Future<void> settle([int ms = 900]) async {
      for (var i = 0; i < ms ~/ 50; i++) {
        await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 25)));
        await tester.pump(const Duration(milliseconds: 50));
      }
    }

    Future<void> save(String name) async {
      final box = shot.currentContext!.findRenderObject()! as RenderRepaintBoundary;
      await tester.runAsync(() async {
        final image = await box.toImage(pixelRatio: 1.5);
        final data = await image.toByteData(format: ui.ImageByteFormat.png);
        final file = File('$out/${(++n).toString().padLeft(2, '0')}-$name.png')..createSync(recursive: true);
        file.writeAsBytesSync(data!.buffer.asUint8List());
      });
    }

    await tester.runAsync(() async {
      for (final (family, file) in [('Geist', 'Geist.ttf'), ('GeistMono', 'GeistMono.ttf')]) {
        await (FontLoader(family)..addFont(rootBundle.load('assets/fonts/$file'))).load();
      }
    });
    await tester.pumpWidget(
      ProviderScope(
        retry: (_, _) => null,
        overrides: [vaultProvider.overrideWithValue(vault), cacheRootProvider.overrideWithValue(() async => cache)],
        child: RepaintBoundary(key: shot, child: const UbyssApp()),
      ),
    );
    await settle();
    await save('pair');

    final link = (await tester.runAsync(() async {
      final http = HttpClient();
      final res = await (await http.getUrl(Uri.parse('http://127.0.0.1:8794/pair'))).close();
      final text = (jsonDecode(await utf8.decodeStream(res)) as Map<String, Object?>)['link']! as String;
      http.close(force: true);
      return pairWith(PairingLink.parse(text), 'Screens');
    }))!;
    final scope = ProviderScope.containerOf(tester.element(find.byType(UbyssApp)));
    await tester.runAsync(() => scope.read(serversProvider.notifier).add(link));
    await settle(2500);
    await save('home');

    final router = scope.read(routerProvider);
    Future<void> open(String text) async {
      await tester.tap(find.text(text).first);
      await settle(1500);
    }

    await open('Compare solar panel suppliers');
    await save('review');
    await tester.tap(find.text('Changes').last);
    await settle();
    await save('changes');
    await tester.tapAt(const Offset(195, 60));
    await settle(500);
    await tester.tap(find.bySemanticsLabel('Reject').last);
    await settle();
    await save('reject');
    await tester.tapAt(const Offset(195, 60));
    await settle(500);
    await open('Steps');
    await save('steps');
    await open('Compare');
    await save('step');
    router.pop();
    await settle(500);
    await open('Brief');
    await save('brief');
    router.go('/inbox');
    await settle(1500);
    await save('inbox');
    await open('Refund for order 4812');
    await save('question');
    router.go('/inbox');
    await settle(1000);
    await tester.tap(find.text('Problems'));
    await settle(1200);
    await save('problems');
    await open('Stock levels, nightly');
    await save('failed');
    router.go('/workspaces');
    await settle(1200);
    await save('workspaces');
    await open('Market research');
    await save('workspace');
    await open('Heat pumps for small offices');
    await save('running');
    router.go('/menu');
    await settle(1000);
    await save('menu');
    await tester.tap(find.bySemanticsLabel('New task').last);
    await settle(2000);
    await save('new-task');
    await tester.tap(find.text('Choose').last);
    await settle(800);
    await save('day');

    await tester.pumpWidget(const SizedBox());
    await settle(500);
    await tester.pump(const Duration(minutes: 1));
    cache.deleteSync(recursive: true);
  }, timeout: const Timeout(Duration(minutes: 3)));
}
