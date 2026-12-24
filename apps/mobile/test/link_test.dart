import 'package:flutter_test/flutter_test.dart';
import 'package:ubyss_mobile/core/link/server_link.dart';

void main() {
  final pin = 'A' * 43, room = 'b' * 43;
  String words(String link) {
    try {
      PairingLink.parse(link);
    } on FormatException catch (e) {
      return e.message;
    }
    return 'ok';
  }

  test('reads the code of a computer', () {
    final link = PairingLink.parse('ubyss://pair?v=1&code=dev_x&pin=$pin&at=192.168.1.4%3A8788%2Cstudio.local%3A8788&relay=wss%3A%2F%2Frelay.example&room=$room');
    expect(link.code, 'dev_x');
    expect(link.address.hosts, ['192.168.1.4:8788', 'studio.local:8788']);
    expect('${link.address.relay}', 'wss://relay.example');
    final back = ServerAddress.fromJson(link.address.toJson());
    expect(back.hosts, link.address.hosts);
    expect((back.pin, back.relay, back.room), (pin, link.address.relay, room));
  });

  test('reads the code of a hosted Ubyss', () {
    final link = PairingLink.parse('ubyss://pair?v=1&code=dev_x&url=https%3A%2F%2Fubyss.example.com');
    expect('${link.address.url}', 'https://ubyss.example.com');
    expect(link.address.isComputer, isFalse);
  });

  test('turns away anything that is not a safe pairing code', () {
    expect(words('https://example.com'), 'This is not a Ubyss pairing code');
    expect(words('ubyss://pair?v=2&code=dev_x&url=https://a.b'), 'Update the app to use this code');
    expect(words('ubyss://pair?v=1&url=https://a.b'), 'This pairing code is not complete');
    expect(words('ubyss://pair?v=1&code=dev_x&url=http://a.b'), 'The address must start with https');
    expect(words('ubyss://pair?v=1&code=dev_x&pin=short&at=1.2.3.4:5'), 'This pairing code is not complete');
    expect(words('ubyss://pair?v=1&code=dev_x&pin=$pin&relay=ws://relay.example&room=$room'), 'The relay in this code is not secure');
    expect(words('ubyss://pair?v=1&code=dev_x&pin=$pin&at=1.2.3.4:5&relay=wss://relay.example&room=${room.substring(0, 11)}'), 'This pairing code is not complete');
    expect(words('ubyss://pair?v=1&code=dev_x&pin=$pin&at=1.2.3.4:5&relay=wss://relay.example'), 'This pairing code is not complete');
    expect(words('ubyss://pair?v=1&code=dev_x&pin=$pin'), 'This code has no way to reach the computer');
  });

  test('takes an address as people type it', () {
    expect('${webAddress(' ubyss.example.com ')}', 'https://ubyss.example.com');
    expect('${webAddress('https://ubyss.example.com:8443/inbox?x=1')}', 'https://ubyss.example.com:8443');
    expect('${webAddress('localhost:8787')}', 'http://localhost:8787');
    expect(() => webAddress('http://ubyss.example.com'), throwsFormatException);
    expect(() => webAddress('https://me@evil.example'), throwsFormatException);
    expect(() => webAddress(''), throwsFormatException);
  });
}
