import 'dart:async';
import 'dart:math';

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/api/data.dart';
import '../../core/api/models.dart';
import '../../core/session/session.dart';
import '../../ui/format.dart';
import '../../ui/parts.dart';
import '../common.dart';

/// Opens the sheet that starts a task, in [workspaceId] when it is known.
Future<void> newTask(BuildContext context, {String? workspaceId}) async {
  final router = GoRouter.of(context);
  final id = await showSheet<String>(context, 'New task', (_) => _NewTask(workspaceId));
  if (id != null) unawaited(router.push('/tasks/$id'));
}

/// The workspace and workflow used last, for the next task in this sitting.
String? _lastWorkspace;
final _lastType = <String, String>{};

class _NewTask extends ConsumerStatefulWidget {
  const _NewTask(this.workspaceId);
  final String? workspaceId;
  @override
  ConsumerState<_NewTask> createState() => _NewTaskState();
}

class _NewTaskState extends ConsumerState<_NewTask> with Doing {
  late String? _space = widget.workspaceId ?? _lastWorkspace;
  String? _type;
  final _text = <String, TextEditingController>{};
  final _picked = <String, String>{};
  String _once = _newKey();
  Timer? _soon;
  Estimate? _estimate;
  int _asked = 0;

  static String _newKey() {
    final r = Random.secure();
    return 'phone-${List.generate(16, (_) => r.nextInt(256).toRadixString(16).padLeft(2, '0')).join()}';
  }

  @override
  void dispose() {
    _soon?.cancel();
    for (final c in _text.values) {
      c.dispose();
    }
    super.dispose();
  }

  TextEditingController _of(BriefField f) => _text.putIfAbsent(f.key, () => TextEditingController(text: f.initial));

  Map<String, String> _brief(TaskType type) => {
    for (final f in type.fields)
      if ((switch (f.kind) {
            FieldKind.select || FieldKind.checkbox || FieldKind.date => _picked[f.key] ?? f.initial ?? '',
            FieldKind.file => '',
            _ => _of(f).text.trim(),
          })
          case final v when v.isNotEmpty) f.key: v,
  };

  /// Asks for the estimate once typing rests, and drops an answer that a newer question overtook.
  void _changed(TaskType type) {
    // Other words are another task: trying again after a lost connection only repeats the same one.
    setState(() => _once = _newKey());
    _soon?.cancel();
    _soon = Timer(const Duration(milliseconds: 500), () => _ask(type));
  }

  Future<void> _ask(TaskType type) async {
    final turn = ++_asked;
    try {
      final e = await ref.read(actionsProvider).estimate(_space!, type.id, _brief(type));
      if (mounted && turn == _asked) setState(() => _estimate = e);
    } on Exception {
      if (mounted && turn == _asked) setState(() => _estimate = null);
    }
  }

  Future<void> _start(TaskType type) async {
    String? id;
    final ok = await run('start', () async => id = (await ref.read(actionsProvider).start(_space!, type.id, _brief(type), once: _once)).id);
    if (!ok || !mounted) return;
    _lastWorkspace = _space;
    _lastType[_space!] = type.id;
    Navigator.pop(context, id);
  }

  @override
  Widget build(BuildContext context) {
    final spaces = ref.watch(workspacesProvider);
    if (!spaces.hasValue) return SizedBox(height: 240, child: Loading(spaces, label: 'Loading workspaces', child: (_) => const SizedBox.shrink()));
    final all = spaces.requireValue.value;
    if (all.isEmpty) return const Empty('Make a workspace on a computer first');
    final space = all.where((w) => w.id == _space).firstOrNull ?? all.first;
    _space = space.id;
    final detail = ref.watch(workspaceProvider(space.id));
    final types = detail.value?.value.taskTypes ?? const <TaskType>[];
    final wanted = _type ?? _lastType[space.id];
    final type = types.where((t) => t.id == wanted).firstOrNull ?? types.firstOrNull;
    if (type != null && type.id != _type) {
      _type = type.id;
      _soon?.cancel();
      _soon = Timer(Duration.zero, () => _ask(type));
    }
    final brief = type == null ? const <String, String>{} : _brief(type);
    final needsFile = type?.fields.any((f) => f.kind == FieldKind.file && f.required) ?? false;
    final ready = type != null && !needsFile && type.fields.every((f) => !f.required || f.kind == FieldKind.file || brief.containsKey(f.key));
    final online = ref.watch(reachableProvider);
    final e = _estimate;
    return SheetBody(
      actions: [UbButton('Start task', look: Look.navy, busy: doing != null, onTap: ready && online ? () => _start(type) : null)],
      children: [
        UbCard(
          color: Hue.raised,
          children: [
            UbRow(
              lead: WorkspaceAvatar(id: space.id, value: space.avatar, size: 22),
              title: space.name,
              height: 48,
              chevron: true,
              onTap: () async {
                final id = await pickOne(context, 'Workspace', [for (final w in all) (w.id, w.name, WorkspaceAvatar(id: w.id, value: w.avatar, size: 24))], current: space.id);
                if (id != null && id != _space) {
                  setState(() {
                    _space = id;
                    _type = null;
                    _estimate = null;
                  });
                }
              },
            ),
            if (type != null)
              UbRow(
                icon: Ic.workflow,
                title: type.name,
                height: 48,
                chevron: types.length > 1,
                onTap: types.length < 2
                    ? null
                    : () async {
                        final id = await pickOne(context, 'Workflow', [for (final t in types) (t.id, t.name, null)], current: type.id);
                        if (id != null) setState(() => _type = id);
                        final next = types.where((t) => t.id == id).firstOrNull;
                        if (next != null) _changed(next);
                      },
              ),
          ],
        ),
        if (type == null) detail.hasValue ? const Empty('This workspace has no workflow yet') : SizedBox(height: 120, child: Loading(detail, label: 'Loading workflows', child: (_) => const SizedBox.shrink())),
        if (type != null) for (final f in type.fields) _field(type, f),
        if (needsFile) const ErrorLine('This workflow needs a file, so start it on a computer'),
        if (type != null)
          UbCard(
            color: Hue.raised,
            children: [
              UbRow(
                icon: Ic.budget,
                title: 'Estimate',
                sub: Text([plural(type.steps, 'step'), if ((e?.seconds ?? 0) > 0) 'about ${duration(Duration(seconds: e!.seconds!))}'].join(', '), style: Type.small),
                right: Text(
                  e == null ? '' : (e.known ? '' : 'about ') + (money(e.median) == money(e.high) ? money(e.median) : '${money(e.median)} to ${money(e.high)}'),
                  style: Type.mono.tint(Hue.ink),
                ),
              ),
            ],
          ),
        ?wrongLine,
      ],
    );
  }

  Widget _field(TaskType type, BriefField f) {
    final name = f.required ? f.label : '${f.label} (optional)';
    final picked = _picked[f.key] ?? f.initial;
    void pick(String? v) {
      if (v == null) return;
      _picked[f.key] = v;
      _changed(type);
    }

    return switch (f.kind) {
      FieldKind.file => const SizedBox.shrink(),
      FieldKind.checkbox => UbCard(
        color: Hue.raised,
        children: [UbRow(title: f.label, height: 52, right: Toggle(on: picked == 'yes', label: f.label, onChanged: (v) => pick(v ? 'yes' : 'no')))],
      ),
      FieldKind.select => _choice(name, picked, () async => pick(await pickOne(context, f.label, [if (!f.required) ('', 'None', null), for (final o in f.options) (o, o, null)], current: picked))),
      FieldKind.date => _choice(name, picked, () async => pick(await showSheet<String>(context, f.label, (_) => DaySheet(initial: DateTime.tryParse(picked ?? ''))))),
      _ => UbField(
        label: name,
        controller: _of(f),
        hint: f.placeholder ?? f.help,
        lines: f.kind == FieldKind.longtext || f == type.fields.first ? 4 : 1,
        capitals: f.kind == FieldKind.text || f.kind == FieldKind.longtext,
        type: switch (f.kind) {
          FieldKind.number => const TextInputType.numberWithOptions(decimal: true, signed: true),
          FieldKind.email => TextInputType.emailAddress,
          FieldKind.url => TextInputType.url,
          _ => null,
        },
        onChanged: (_) => _changed(type),
      ),
    };
  }

  Widget _choice(String label, String? value, VoidCallback onTap) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    spacing: 6,
    children: [
      Text(label, style: Type.body),
      Tap(
        onTap: onTap,
        color: Hue.raised,
        child: Container(
          height: 48,
          padding: const EdgeInsets.symmetric(horizontal: 12),
          decoration: BoxDecoration(border: Border.all(color: Hue.lineStrong), borderRadius: BorderRadius.circular(8)),
          child: Row(
            children: [
              Expanded(child: Text(value == null || value.isEmpty ? 'Choose' : value, maxLines: 1, overflow: TextOverflow.ellipsis, style: Type.field.tint(value == null || value.isEmpty ? Hue.muted : Hue.ink))),
              const UbIcon(Ic.down, size: 16),
            ],
          ),
        ),
      ),
    ],
  );
}
