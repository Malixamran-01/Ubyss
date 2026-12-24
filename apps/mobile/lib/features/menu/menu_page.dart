import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart' show showLicensePage;

import '../../core/api/data.dart';
import '../../core/link/connection.dart';
import '../../core/link/server_link.dart';
import '../../core/session/session.dart';
import '../../ui/parts.dart';
import '../common.dart';

/// Who is signed in, which Ubyss this is, and how the phone reaches it.
class MenuPage extends ConsumerStatefulWidget {
  const MenuPage({super.key});
  @override
  ConsumerState<MenuPage> createState() => _MenuPageState();
}

class _MenuPageState extends ConsumerState<MenuPage> with Doing {
  Future<void> _remove(ServerLink link) async {
    final sure = await confirm(
      context,
      title: 'Remove ${link.orgName} from this phone?',
      body: 'This phone signs out and forgets what it kept. Pair it again to come back.',
      action: 'Remove',
      keep: 'Keep it',
    );
    if (!sure) return;
    await run('remove', () async {
      try {
        await ref.read(actionsProvider).endToken();
      } on Exception {
        // Unreachable, or already removed there: the phone still forgets it.
        if (!mounted) return;
        final anyway = await confirm(
          context,
          title: 'Ubyss could not be told',
          body: 'The phone can forget it now. Then remove this phone in Settings, Phones too.',
          action: 'Forget it here',
          keep: 'Keep it',
        );
        if (!anyway) return;
      }
      await ref.read(serversProvider.notifier).remove(link);
    });
  }

  @override
  Widget build(BuildContext context) {
    final session = ref.watch(sessionProvider).value;
    final servers = ref.watch(serversProvider).value;
    final online = ref.watch(reachableProvider);
    final current = servers?.current;
    final via = !online
        ? "Can't be reached"
        : switch (session?.api.connection.via) {
            Via.network => 'On this network',
            Via.relay => 'Through the relay',
            Via.web => 'Over the internet',
            null => 'Connecting',
          };
    final others = [for (final s in servers?.all ?? const <ServerLink>[]) if (s.id != current?.id) s];
    return Column(
      children: [
        const BigTop('Menu'),
        Expanded(
          child: ListView(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 24),
            children: [
              if (session != null)
                UbCard(
                  children: [
                    UbRow(
                      icon: Ic.team,
                      title: session.me.name,
                      sub: Text('${session.me.role.isEmpty ? '' : '${session.me.role[0].toUpperCase()}${session.me.role.substring(1)}, '}${session.me.orgName}', style: Type.small),
                      height: 64,
                    ),
                  ],
                ),
              const SizedBox(height: 16),
              const Section('Connected to'),
              const SizedBox(height: 8),
              UbCard(
                children: [
                  if (current != null)
                    UbRow(
                      icon: current.address.isComputer ? Ic.device : Ic.cloud,
                      title: current.place,
                      sub: Text(via, style: Type.small),
                      right: online ? const UbIcon(Ic.check, size: 18, color: Hue.link) : const UbIcon(Ic.warn, size: 18, color: Hue.warn),
                    ),
                  for (final s in others)
                    UbRow(
                      icon: s.address.isComputer ? Ic.device : Ic.cloud,
                      title: s.orgName.isEmpty ? s.place : s.orgName,
                      sub: Text(s.place, style: Type.small),
                      right: Text('Switch', style: Type.buttonSmall.tint(Hue.link)),
                      onTap: () => ref.read(serversProvider.notifier).use(s),
                    ),
                  UbRow(icon: Ic.plus, title: 'Connect another Ubyss', height: 52, chevron: true, onTap: () => context.push('/pair?more=1')),
                ],
              ),
              const SizedBox(height: 16),
              UbCard(
                children: [
                  UbRow(icon: Ic.info, title: 'Licences', height: 52, chevron: true, onTap: () => showLicensePage(context: context, applicationName: 'Ubyss')),
                  if (current != null)
                    UbRow(
                      lead: doing == 'remove' ? const Loader(size: 18) : const UbIcon(Ic.signOut),
                      title: 'Remove from this phone…',
                      height: 52,
                      onTap: doing == null ? () => _remove(current) : null,
                    ),
                ],
              ),
              ?wrongLine,
            ],
          ),
        ),
      ],
    );
  }
}
