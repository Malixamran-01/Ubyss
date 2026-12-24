import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/api/api.dart';
import '../../core/link/server_link.dart';
import '../../core/session/session.dart';
import '../../ui/parts.dart';
import '../common.dart';

/// The first screen: scan the code of a computer or of Ubyss Cloud, or sign in at an address.
class PairPage extends ConsumerStatefulWidget {
  const PairPage({this.more = false, super.key});

  /// Adding another Ubyss, so there is something to go back to.
  final bool more;
  @override
  ConsumerState<PairPage> createState() => _PairPageState();
}

class _PairPageState extends ConsumerState<PairPage> with Doing {
  Future<void> _use(String text) => run('pair', () async {
    final link = PairingLink.parse(text);
    await _done(await pairWith(link, ref.read(phoneNameProvider)));
  });

  Future<void> _done(ServerLink link) async {
    await ref.read(serversProvider.notifier).add(link);
    ref.invalidate(sessionProvider);
    if (mounted) context.go('/');
  }

  Future<void> _scan() async {
    final text = await Navigator.of(context, rootNavigator: true).push(PageRouteBuilder<String>(pageBuilder: (_, _, _) => const _Scanner()));
    if (text != null) await _use(text);
  }

  Future<void> _paste() async {
    final text = (await Clipboard.getData(Clipboard.kTextPlain))?.text ?? '';
    // The code works once and would open this account: it does not stay on the clipboard.
    if (text.startsWith('ubyss://pair')) await Clipboard.setData(const ClipboardData(text: ''));
    await _use(text);
  }

  Future<void> _address() async {
    final link = await showSheet<ServerLink>(context, 'Sign in at an address', (_) => const _AddressSheet());
    if (link != null) await _done(link);
  }

  @override
  Widget build(BuildContext context) => UbPage(
    top: widget.more ? const BackTop() : const SafeArea(bottom: false, child: SizedBox(height: 32)),
    body: SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(24, 24, 24, 32),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 12,
        children: [
          const Align(alignment: Alignment.centerLeft, child: BrandMark()),
          const SizedBox(height: 4),
          Semantics(header: true, child: Text('Connect to Ubyss', style: Type.page)),
          const SizedBox(height: 4),
          const UbCard(children: [_Step(1, 'Open Ubyss on your computer'), _Step(2, 'Go to Settings, Phones'), _Step(3, 'Scan the code it shows')]),
          const SizedBox(height: 4),
          UbButton('Scan the code', look: Look.navy, icon: Ic.phone, busy: doing == 'pair', onTap: _scan),
          UbButton('Paste a pairing link', icon: Ic.copy, onTap: doing == null ? _paste : null),
          UbButton('Sign in at an address', icon: Ic.signIn, onTap: when('address', _address)),
          ?wrongLine,
        ],
      ),
    ),
  );
}

class _Step extends StatelessWidget {
  const _Step(this.n, this.text);
  final int n;
  final String text;
  @override
  Widget build(BuildContext context) => UbRow(
    lead: Text('$n', style: Type.mono.copyWith(fontSize: 14, color: Hue.muted)),
    title: text,
    height: 52,
  );
}

class _Scanner extends StatefulWidget {
  const _Scanner();
  @override
  State<_Scanner> createState() => _ScannerState();
}

class _ScannerState extends State<_Scanner> {
  final _camera = MobileScannerController(formats: const [BarcodeFormat.qrCode]);
  bool _found = false, _other = false;

  @override
  void dispose() {
    unawaited(_camera.dispose());
    super.dispose();
  }

  void _see(BarcodeCapture seen) {
    if (_found) return;
    for (final code in seen.barcodes) {
      final text = code.rawValue;
      if (text == null) continue;
      if (text.startsWith('ubyss://pair')) {
        _found = true;
        Navigator.pop(context, text);
        return;
      }
      if (!_other) setState(() => _other = true);
    }
  }

  @override
  Widget build(BuildContext context) => UbPage(
    top: const BackTop(title: 'Scan the code'),
    body: Padding(
      padding: const EdgeInsets.all(16),
      child: Column(
        spacing: 16,
        children: [
          Expanded(
            child: ClipRRect(
              borderRadius: BorderRadius.circular(16),
              child: MobileScanner(
                controller: _camera,
                onDetect: _see,
                placeholderBuilder: (_) => const ColoredBox(color: Hue.card),
                errorBuilder: (_, error) => ColoredBox(
                  color: Hue.card,
                  child: Center(
                    child: Padding(
                      padding: const EdgeInsets.all(24),
                      child: Text(
                        error.errorCode == MobileScannerErrorCode.permissionDenied ? 'Allow the camera for Ubyss in the phone\'s settings' : 'The camera could not start',
                        textAlign: TextAlign.center,
                        style: Type.body.tint(Hue.ink),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
          SafeArea(top: false, child: Text(_other ? 'That is not a Ubyss pairing code' : 'Settings, Phones on your computer or the web', style: Type.body)),
        ],
      ),
    ),
  );
}

/// Signing in happens in the phone's own browser, where the person's passwords, passkeys and single sign-on are.
/// The app never sees any of them: it waits for the approval and gets a token of its own.
class _AddressSheet extends ConsumerStatefulWidget {
  const _AddressSheet();
  @override
  ConsumerState<_AddressSheet> createState() => _AddressSheetState();
}

class _AddressSheetState extends ConsumerState<_AddressSheet> with Doing {
  final _address = TextEditingController();
  String? _code;

  @override
  void dispose() {
    _address.dispose();
    super.dispose();
  }

  Future<void> _start() => run('sign in', () async {
    final text = _address.text.trim();
    // A pairing link belongs here too: this is the field people will put it in.
    final link = text.startsWith('ubyss:')
        ? await pairWith(PairingLink.parse(text), ref.read(phoneNameProvider))
        : await signInAt(
            webAddress(text),
            ref.read(phoneNameProvider),
            wanted: () => mounted,
            show: (page, code) async {
              if (mounted) setState(() => _code = code);
              if (!await launchUrl(page, mode: LaunchMode.externalApplication)) throw const ApiException(0, 'The browser could not be opened');
            },
          );
    if (link != null && mounted) Navigator.pop(context, link);
  });

  @override
  Widget build(BuildContext context) => SheetBody(
    actions: [UbButton(_address.text.trim().startsWith('ubyss:') ? 'Pair' : 'Continue in the browser', look: Look.navy, busy: doing != null, onTap: _start)],
    children: [
      UbField(label: 'Address', controller: _address, hint: 'ubyss.example.com', autofocus: true, capitals: false, type: TextInputType.url, onChanged: (_) => setState(() {}), onDone: _start),
      if (doing != null && _code != null)
        Row(
          children: [
            Expanded(child: Text('Allow this phone, code', style: Type.body)),
            Text(_code!, style: Type.mono.copyWith(fontSize: 16, color: Hue.ink)),
          ],
        ),
      ?wrongLine,
    ],
  );
}
