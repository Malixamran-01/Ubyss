import 'package:flutter/widgets.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:material_ui/material_ui.dart' show SelectionArea;
import 'package:url_launcher/url_launcher.dart';

import 'parts.dart';

/// What an agent wrote. It is not trusted: pictures are never fetched, and a link shows where it goes first.
class Prose extends StatelessWidget {
  const Prose(this.text, {super.key});
  final String text;

  @override
  Widget build(BuildContext context) => SelectionArea(
    child: MarkdownBody(
      data: text,
      imageBuilder: (uri, title, alt) => Text(alt?.isNotEmpty ?? false ? alt! : 'Picture', style: Type.body),
      onTapLink: (_, href, _) => _open(context, href),
      styleSheet: MarkdownStyleSheet(
        p: Type.reading,
        a: Type.reading.tint(Hue.link),
        strong: const TextStyle(fontWeight: FontWeight.w600, fontVariations: [FontVariation.weight(600)]),
        em: const TextStyle(fontStyle: FontStyle.italic),
        h1: Type.title,
        h2: Type.bar,
        h3: Type.section.copyWith(fontSize: 16),
        h4: Type.section,
        h5: Type.section,
        h6: Type.section,
        h1Padding: const EdgeInsets.only(top: 8),
        h2Padding: const EdgeInsets.only(top: 8),
        h3Padding: const EdgeInsets.only(top: 4),
        blockSpacing: 12,
        listBullet: Type.reading.tint(Hue.muted),
        listIndent: 22,
        code: Type.mono.copyWith(color: Hue.ink, backgroundColor: Hue.raised),
        codeblockPadding: const EdgeInsets.all(12),
        codeblockDecoration: BoxDecoration(color: Hue.raised, border: Border.all(color: Hue.line), borderRadius: BorderRadius.circular(8)),
        blockquotePadding: const EdgeInsets.only(left: 12),
        blockquoteDecoration: const BoxDecoration(border: Border(left: BorderSide(color: Hue.lineStrong, width: 2))),
        tableHeadAlign: TextAlign.start,
        tableHead: Type.body.tint(Hue.ink2),
        tableBody: Type.body.tint(Hue.ink),
        tableBorder: const TableBorder(horizontalInside: BorderSide(color: Hue.line), bottom: BorderSide(color: Hue.line)),
        tableCellsPadding: const EdgeInsets.fromLTRB(0, 10, 16, 10),
        tableColumnWidth: const IntrinsicColumnWidth(),
        horizontalRuleDecoration: const BoxDecoration(border: Border(top: BorderSide(color: Hue.line))),
      ),
    ),
  );

  Future<void> _open(BuildContext context, String? href) async {
    final uri = Uri.tryParse(href ?? '');
    if (uri == null || !(uri.scheme == 'https' || uri.scheme == 'http' || uri.scheme == 'mailto')) return;
    if (await confirm(context, title: 'Open this link?', body: '$uri', action: 'Open', danger: false)) {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
    }
  }
}

/// Text as it was written, to read and copy.
class SelectableProse extends StatelessWidget {
  const SelectableProse(this.text, {this.mono = false, super.key});
  final String text;
  final bool mono;
  @override
  Widget build(BuildContext context) => SelectionArea(child: Text(text, style: mono ? Type.mono.tint(Hue.ink) : Type.reading));
}
