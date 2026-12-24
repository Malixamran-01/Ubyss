import 'dart:convert';

/// How to reach one Ubyss: an https address, or someone's own computer (found on this network, or through a relay).
class ServerAddress {
  const ServerAddress.web(Uri this.url) : pin = null, hosts = const [], relay = null, room = null;
  const ServerAddress.computer({required String this.pin, this.hosts = const [], this.relay, this.room}) : url = null;

  /// Set for Ubyss Cloud and any Ubyss with its own https address.
  final Uri? url;

  /// SHA-256 of the computer's certificate, in base64url. No other certificate is accepted.
  final String? pin;
  final List<String> hosts;
  final Uri? relay;
  final String? room;

  bool get isComputer => pin != null;

  Map<String, Object?> toJson() => {
    if (url != null) 'url': '$url',
    if (pin != null) ...{'pin': pin, 'hosts': hosts, if (relay != null) 'relay': '$relay', if (room != null) 'room': room},
  };

  factory ServerAddress.fromJson(Map<String, Object?> j) => j['pin'] is String
      ? ServerAddress.computer(
          pin: j['pin']! as String,
          hosts: [...(j['hosts'] as List<Object?>? ?? const []).whereType<String>()],
          relay: j['relay'] is String ? Uri.parse(j['relay']! as String) : null,
          room: j['room'] as String?,
        )
      : ServerAddress.web(Uri.parse(j['url']! as String));
}

/// What the code on Settings, Phones holds: where Ubyss is, and a code that pairs one phone once.
class PairingLink {
  const PairingLink(this.address, this.code);
  final ServerAddress address;
  final String code;

  static final _host = RegExp(r'^(\d{1,3}(\.\d{1,3}){3}|[A-Za-z0-9.-]+):\d{1,5}$');
  static final _name = RegExp(r'^[A-Za-z0-9_-]{43}$');

  /// Throws a [FormatException] with words for the person when it is not a pairing code.
  factory PairingLink.parse(String text) {
    final uri = Uri.tryParse(text.trim());
    if (uri == null || uri.scheme != 'ubyss' || uri.host != 'pair') throw const FormatException('This is not a Ubyss pairing code');
    final q = uri.queryParameters;
    if (q['v'] != '1') throw const FormatException('Update the app to use this code');
    final code = q['code'] ?? '';
    if (!code.startsWith('dev_') || code.length > 200) throw const FormatException('This pairing code is not complete');
    final pin = q['pin'];
    if (pin == null) return PairingLink(ServerAddress.web(webAddress(q['url'] ?? '')), code);
    if (!_name.hasMatch(pin)) throw const FormatException('This pairing code is not complete');
    final relay = q['relay'] == null ? null : Uri.tryParse(q['relay']!);
    if (relay != null && relay.scheme != 'wss' && !(relay.scheme == 'ws' && isThisDevice(relay.host))) {
      throw const FormatException('The relay in this code is not secure');
    }
    final hosts = (q['at'] ?? '').split(',').where(_host.hasMatch).take(6).toList();
    final room = q['room'];
    // Half a link would pair on this network and then fail everywhere else.
    if (relay == null ? room != null : room == null || !_name.hasMatch(room)) throw const FormatException('This pairing code is not complete');
    if (hosts.isEmpty && relay == null) {
      throw const FormatException('This code has no way to reach the computer');
    }
    return PairingLink(ServerAddress.computer(pin: pin, hosts: hosts, relay: relay, room: room), code);
  }
}

/// The phone itself, or the computer running the Android emulator: the only places plain http is accepted.
bool isThisDevice(String host) => host == 'localhost' || host == '127.0.0.1' || host == '10.0.2.2';

/// An address someone typed, such as "ubyss.example.com", as the https address to use.
Uri webAddress(String typed) {
  var text = typed.trim();
  if (text.isEmpty) throw const FormatException('Enter an address');
  if (!text.contains('://')) text = '${isThisDevice(text.split(':').first) ? 'http' : 'https'}://$text';
  final uri = Uri.tryParse(text);
  if (uri == null || uri.host.isEmpty || uri.userInfo.isNotEmpty) throw const FormatException('Enter an address such as ubyss.example.com');
  if (uri.scheme != 'https' && !(uri.scheme == 'http' && isThisDevice(uri.host))) throw const FormatException('The address must start with https');
  return Uri(scheme: uri.scheme, host: uri.host, port: uri.hasPort ? uri.port : null);
}

/// One paired Ubyss, kept in the phone's keychain with its token.
class ServerLink {
  const ServerLink({required this.id, required this.address, required this.token, required this.orgName, required this.userName});
  final String id;
  final ServerAddress address;
  final String token;
  final String orgName;
  final String userName;

  String get place => address.isComputer ? 'Your computer' : address.url!.host;

  Map<String, Object?> toJson() => {'id': id, 'address': address.toJson(), 'token': token, 'orgName': orgName, 'userName': userName};
  factory ServerLink.fromJson(Map<String, Object?> j) => ServerLink(
    id: j['id']! as String,
    address: ServerAddress.fromJson(j['address']! as Map<String, Object?>),
    token: j['token']! as String,
    orgName: j['orgName'] as String? ?? '',
    userName: j['userName'] as String? ?? '',
  );

  static List<ServerLink> decode(String? text) =>
      text == null ? [] : [for (final j in jsonDecode(text) as List<Object?>) ServerLink.fromJson(j! as Map<String, Object?>)];
}
