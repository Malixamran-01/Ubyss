import 'dart:convert';

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/data.dart';
import '../../core/api/models.dart';
import '../../ui/format.dart';
import '../../ui/parts.dart';
import '../../ui/prose.dart';
import '../common.dart';

final _readable = RegExp(r'\.(md|txt|csv|tsv|json|yaml|yml|xml|html|css|js|ts|py|dart|sql|log)$', caseSensitive: false);

/// A picture or text opens here; anything else says what it is and waits for a computer.
class FileRow extends StatelessWidget {
  const FileRow(this.file, {super.key});
  final RunFile file;
  @override
  Widget build(BuildContext context) {
    final opens = file.bytes < 8 << 20 && (file.kind == 'image' || _readable.hasMatch(file.name));
    return UbRow(
      icon: file.kind == 'image' ? Ic.image : Ic.text,
      title: file.name,
      sub: Text(opens ? bytes(file.bytes) : '${bytes(file.bytes)}, opens on a computer', style: Type.small),
      chevron: opens,
      onTap: opens ? () => Navigator.of(context, rootNavigator: true).push(PageRouteBuilder<void>(pageBuilder: (_, _, _) => _FilePage(file))) : null,
    );
  }
}

class _FilePage extends ConsumerWidget {
  const _FilePage(this.file);
  final RunFile file;
  @override
  Widget build(BuildContext context, WidgetRef ref) => UbPage(
    top: BackTop(title: file.name),
    body: Loading(
      ref.watch(fileProvider(file.id)),
      label: 'Opening file',
      onRetry: () => ref.invalidate(fileProvider(file.id)),
      child: (data) => file.kind == 'image'
          ? InteractiveViewer(maxScale: 6, child: Center(child: Image.memory(data, semanticLabel: file.name, errorBuilder: (_, _, _) => const Empty('This picture cannot be shown here'))))
          : SingleChildScrollView(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
              child: file.name.toLowerCase().endsWith('.md') ? Prose(utf8.decode(data, allowMalformed: true)) : SelectableProse(utf8.decode(data, allowMalformed: true), mono: true),
            ),
    ),
  );
}
