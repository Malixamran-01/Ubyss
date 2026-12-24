import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/api/data.dart';
import '../../core/api/models.dart';
import '../../core/session/session.dart';
import '../../ui/format.dart';
import '../../ui/parts.dart';
import '../common.dart';
import '../tasks/decide.dart';

/// Something waiting for this person: what it is, what it asks, and the answer when one tap can give it.
class NeedCard extends ConsumerStatefulWidget {
  const NeedCard(this.item, {super.key});
  final InboxItem item;
  @override
  ConsumerState<NeedCard> createState() => _NeedCardState();
}

class _NeedCardState extends ConsumerState<NeedCard> with Doing {
  @override
  Widget build(BuildContext context) {
    final item = widget.item;
    final me = ref.watch(sessionProvider).value?.me;
    final online = ref.watch(reachableProvider);
    final quick = item.kind == InboxKind.approval && !item.isPermission && (me?.can('approval:decide') ?? false);
    final body = plain(item.body);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Tap(
          radius: 0,
          shrink: false,
          pressed: Hue.raised,
          onTap: item.runId == null ? null : () => context.push('/tasks/${item.runId}'),
          child: Padding(
            padding: EdgeInsets.fromLTRB(16, 16, 16, quick ? 12 : 16),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                SizedBox(width: 24, height: 24, child: Center(child: UbIcon(item.kind == InboxKind.question ? Ic.question : (item.isPermission ? Ic.shield : Ic.approve), color: Hue.warn))),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    spacing: 4,
                    children: [
                      Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Expanded(child: Text(item.task, maxLines: 2, overflow: TextOverflow.ellipsis, style: Type.rowStrong)),
                          const SizedBox(width: 12),
                          Padding(padding: const EdgeInsets.only(top: 3), child: Text(since(item.createdAt), style: Type.monoSmall)),
                        ],
                      ),
                      Meta([
                        if (item.workspaceId != null) WorkspaceName(item.workspaceId!, item.workspaceName ?? '', avatar: ref.watch(avatarProvider(item.workspaceId!))),
                        if (item.ask != null) Text(item.ask!, maxLines: 1, overflow: TextOverflow.ellipsis, style: Type.small.tint(Hue.warn)),
                      ]),
                      if (body.isNotEmpty) Text(body, maxLines: 2, overflow: TextOverflow.ellipsis, style: Type.body),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
        if (quick)
          Padding(
            padding: const EdgeInsets.fromLTRB(52, 0, 16, 16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  spacing: 8,
                  children: [
                    Expanded(child: UbButton('Changes', small: true, onTap: online && doing == null ? () => askForChanges(context, item.approvalId!, item.runId) : null)),
                    Expanded(
                      child: UbButton(
                        'Approve',
                        small: true,
                        look: Look.navy,
                        busy: doing == 'approve',
                        onTap: online ? when('approve', () => ref.read(actionsProvider).decide(item.approvalId!, 'approve', taskId: item.runId)) : null,
                      ),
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
