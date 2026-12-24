import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart' show ColorScheme, Material, MaterialApp, TextSelectionThemeData, ThemeData;

import 'core/api/data.dart';
import 'core/session/session.dart';
import 'features/common.dart';
import 'features/home/home_page.dart';
import 'features/inbox/inbox_page.dart';
import 'features/menu/menu_page.dart';
import 'features/pair/pair_page.dart';
import 'features/tasks/new_task.dart';
import 'features/tasks/step_page.dart';
import 'features/tasks/task_page.dart';
import 'features/workspaces/workspaces_page.dart';
import 'ui/parts.dart';

/// Pages slide in from the side, over the tabs, and back again with the phone's own gesture.
Page<void> _page(GoRouterState state, Widget child) => CustomTransitionPage(
  key: state.pageKey,
  child: child,
  transitionDuration: Move.sheet,
  reverseTransitionDuration: const Duration(milliseconds: 220),
  transitionsBuilder: (context, animation, _, child) => still(context)
      ? FadeTransition(opacity: animation, child: child)
      : SlideTransition(
          position: Tween(begin: const Offset(1, 0), end: Offset.zero).animate(CurvedAnimation(parent: animation, curve: Move.curve, reverseCurve: Curves.easeIn)),
          child: child,
        ),
);

final routerProvider = Provider<GoRouter>((ref) {
  final signedIn = ValueNotifier(ref.read(serversProvider));
  ref.listen(serversProvider, (_, next) => signedIn.value = next);
  final root = GlobalKey<NavigatorState>();
  final router = GoRouter(
    navigatorKey: root,
    refreshListenable: signedIn,
    initialLocation: '/',
    redirect: (context, state) {
      final servers = ref.read(serversProvider);
      final at = state.matchedLocation;
      if (servers.isLoading && !servers.hasValue) return at == '/opening' ? null : '/opening';
      final paired = servers.value?.current != null;
      if (!paired) return at == '/pair' ? null : '/pair';
      return at == '/opening' || at == '/pair' && state.uri.queryParameters['more'] == null ? '/' : null;
    },
    routes: [
      GoRoute(
        path: '/opening',
        builder: (_, _) => const UbPage(top: SizedBox.shrink(), body: LoadingScreen(label: 'Opening Ubyss', motion: Motion.peek)),
      ),
      GoRoute(path: '/pair', pageBuilder: (_, s) => _page(s, PairPage(more: s.uri.queryParameters['more'] != null))),
      StatefulShellRoute.indexedStack(
        builder: (_, _, shell) => Shell(shell),
        branches: [
          StatefulShellBranch(routes: [GoRoute(path: '/', builder: (_, _) => const HomePage())]),
          StatefulShellBranch(routes: [GoRoute(path: '/inbox', builder: (_, _) => const InboxPage())]),
          StatefulShellBranch(routes: [GoRoute(path: '/workspaces', builder: (_, _) => const WorkspacesPage())]),
          StatefulShellBranch(routes: [GoRoute(path: '/menu', builder: (_, _) => const MenuPage())]),
        ],
      ),
      GoRoute(
        parentNavigatorKey: root,
        path: '/workspaces/:id',
        pageBuilder: (_, s) => _page(s, WorkspacePage(s.pathParameters['id']!)),
      ),
      GoRoute(
        parentNavigatorKey: root,
        path: '/tasks/:id',
        pageBuilder: (_, s) => _page(s, TaskPage(s.pathParameters['id']!)),
        routes: [
          GoRoute(
            parentNavigatorKey: root,
            path: 'steps/:step',
            pageBuilder: (_, s) => _page(s, StepPage(s.pathParameters['id']!, s.pathParameters['step']!)),
          ),
        ],
      ),
    ],
  );
  ref.onDispose(() {
    router.dispose();
    signedIn.dispose();
  });
  return router;
});

class UbyssApp extends ConsumerWidget {
  const UbyssApp({super.key});
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    ref.watch(liveProvider);
    return MaterialApp.router(
      title: 'Ubyss',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        fontFamily: 'Geist',
        scaffoldBackgroundColor: Hue.page,
        colorScheme: const ColorScheme.dark(primary: Hue.link, surface: Hue.card, error: Hue.bad),
        textSelectionTheme: const TextSelectionThemeData(cursorColor: Hue.link, selectionColor: Hue.navy, selectionHandleColor: Hue.link),
      ),
      routerConfig: ref.watch(routerProvider),
      // Large text is honoured up to twice the size, which every screen still fits.
      builder: (context, child) => MediaQuery.withClampedTextScaling(maxScaleFactor: 2, child: Material(color: Hue.page, child: child)),
    );
  }
}

/// The four places and the button between them that starts a task.
class Shell extends ConsumerWidget {
  const Shell(this.shell, {super.key});
  final StatefulNavigationShell shell;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final session = ref.watch(sessionProvider);
    if (session.hasError && !session.isLoading) return _NoSession(session.error!);
    final waiting = ref.watch(inboxCountsProvider).value?.needs ?? 0;
    Widget tab(int i, Ic icon, String name, {int count = 0}) {
      final on = shell.currentIndex == i;
      final color = on ? Hue.ink : Hue.muted;
      return Expanded(
        child: Tap(
          onTap: () => shell.goBranch(i, initialLocation: on),
          label: count > 0 ? '$name, $count waiting' : name,
          selected: on,
          child: SizedBox(
            height: 56,
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Stack(
                  clipBehavior: Clip.none,
                  children: [
                    UbIcon(icon, size: 24, color: on ? Hue.link : Hue.muted),
                    if (count > 0) Positioned(left: 21, top: -5, child: MediaQuery.withNoTextScaling(child: Text(count > 99 ? '99+' : '$count', style: Type.monoSmall.tint(Hue.warn)))),
                  ],
                ),
                const SizedBox(height: 4),
                // The bar stays one height; larger text is read by the label instead.
                MediaQuery.withNoTextScaling(child: Text(name, maxLines: 1, style: Type.tab.tint(color))),
              ],
            ),
          ),
        ),
      );
    }

    return UbPage(
      top: const SizedBox.shrink(),
      body: shell,
      bottom: Container(
        decoration: const BoxDecoration(color: Hue.deep, border: Border(top: BorderSide(color: Hue.line))),
        child: SafeArea(
          top: false,
          minimum: const EdgeInsets.only(bottom: 8),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(8, 4, 8, 0),
            child: Row(
              children: [
                tab(0, Ic.home, 'Home'),
                tab(1, Ic.inbox, 'Inbox', count: waiting),
                Expanded(
                  child: Center(
                    child: Tap(
                      label: 'New task',
                      radius: 12,
                      color: Hue.navy,
                      pressed: Hue.navyPressed,
                      onTap: () => newTask(context),
                      child: const SizedBox(width: 52, height: 44, child: Center(child: UbIcon(Ic.plus, size: 22, color: Color(0xFFFFFFFF)))),
                    ),
                  ),
                ),
                tab(2, Ic.workspace, 'Workspaces'),
                tab(3, Ic.menu, 'Menu'),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Nothing to show yet: the pairing ended, or Ubyss was never reached since the app was opened.
class _NoSession extends ConsumerWidget {
  const _NoSession(this.error);
  final Object error;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final link = ref.watch(serversProvider).value?.current;
    final ended = error is SignedOut;
    final (word, why) = ended ? ('This phone is no longer paired', null) : wordsOf(error);
    return UbPage(
      top: const SizedBox.shrink(),
      body: Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: 12,
            children: [
              if (link != null) Text(link.orgName, textAlign: TextAlign.center, style: Type.title),
              ErrorLine(word, why: why),
              if (!ended) UbButton('Try again', look: Look.navy, onTap: () => ref.invalidate(sessionProvider)),
              UbButton(ended ? 'Pair again' : 'Use another Ubyss', look: ended ? Look.navy : Look.ghost, onTap: () => context.push('/pair?more=1')),
              if (ended && link != null) UbButton('Remove it', look: Look.plain, onTap: () => ref.read(serversProvider.notifier).remove(link)),
            ],
          ),
        ),
      ),
    );
  }
}
