import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:ubyss_mobile/core/api/models.dart';
import 'package:ubyss_mobile/features/pair/pair_page.dart';
import 'package:ubyss_mobile/ui/format.dart';
import 'package:ubyss_mobile/ui/parts.dart';

Run run(String status, int done, int total) =>
    Run.fromJson({'id': 'r', 'workspaceId': 'w', 'status': status, 'stepsDone': done, 'stepsTotal': total, 'createdAt': '2026-12-24T09:00:00Z'});

Map<String, Object?> step(String key, String status, {String kind = 'role', String? output, Map<String, Object?> more = const {}}) =>
    {'id': key, 'key': key, 'kind': kind, 'status': status, 'output': output, ...more};

void main() {
  test('money and time read as they do on the web', () {
    expect([0, 0.00001, 0.0042, 0.41, 12.5].map((v) => money(v.toDouble())), [r'$0.00', r'under $0.0001', r'$0.0042', r'$0.41', r'$12.50']);
    expect([limit(1), limit(2.5)], [r'$1', r'$2.50']);
    final now = DateTime(2026, 12, 24, 14);
    expect(since(DateTime(2026, 12, 24, 13, 59, 50), now), 'now');
    expect(since(DateTime(2026, 12, 24, 13, 48), now), '12 min');
    expect(since(DateTime(2026, 12, 24, 11), now), '3 h');
    expect(since(DateTime(2026, 12, 23, 23), now), 'Wed');
    expect(since(DateTime(2026, 12, 4), now), '4 Dec');
    expect(dayGroup(DateTime(2026, 12, 23, 23), now), 'Yesterday');
    expect(dayGroup(DateTime(2026, 12, 2), now), 'Earlier this month');
    expect(dayGroup(DateTime(2025, 11, 2), now), 'Nov 2025');
    expect(duration(const Duration(minutes: 3, seconds: 10)), '3 min 10 s');
    expect(stepLabel('check_prices~2'), 'Check prices, call 2');
    expect(plain('## Hi **there**\n- see [this](https://x.y)'), 'Hi there see this');
  });

  test('the step rail shows where a task stands', () {
    expect(railOf(run('waiting', 3, 4)), [Seg.done, Seg.done, Seg.done, Seg.wait]);
    expect(railOf(run('failed', 1, 3)), [Seg.done, Seg.fail, Seg.todo]);
    expect(railOf(run('succeeded', 1, 2)), [Seg.done, Seg.done]);
    expect(railOf(run('cancelled', 1, 3)), [Seg.done, Seg.todo, Seg.todo]);
  });

  test('finds what a task waits for', () {
    Run of(List<Map<String, Object?>> steps) => Run.fromJson({'id': 'r', 'workspaceId': 'w', 'status': 'waiting', 'steps': steps});
    final review = of([
      step('compare', 'superseded', output: 'old'),
      step('compare2', 'succeeded', output: 'new'),
      step('review', 'waiting', kind: 'approval', more: {'approval': {'approvalId': 'a1'}}),
    ]).waiting!;
    expect((review.kind, review.approvalId, review.made?.output), (WaitKind.review, 'a1', 'new'));
    final question = of([step('agent', 'waiting', more: {'question': {'approvalId': 'a2', 'prompt': 'Refund?'}})]).waiting!;
    expect((question.kind, question.prompt), (WaitKind.question, 'Refund?'));
    expect(of([step('mail', 'waiting', more: {'permission': {'approvalId': 'a3'}})]).waiting!.kind, WaitKind.permission);
    // A model is deciding: nobody is asked yet.
    expect(of([step('review', 'waiting', kind: 'approval', more: {'approval': {'approvalId': 'a4'}, 'decider': {'state': 'deciding'}})]).waiting, isNull);
  });

  test('an inbox title is what is asked, then the task', () {
    InboxItem item(String title) => InboxItem.fromJson({'id': 'i', 'kind': 'approval', 'title': title, 'approvalId': 'a', 'createdAt': '2026-12-24T09:00:00.123456Z'});
    expect((item('Approve the brief: Heat pumps: Porto').ask, item('Approve the brief: Heat pumps: Porto').task), ('Approve the brief', 'Heat pumps: Porto'));
    expect(item('Allow Send mail: Invoices').isPermission, isTrue);
    expect(item('x').cursor, '2026-12-24T09:00:00.123456Z|i');
  });

  test('a workspace has the same face as on the web', () {
    expect(WorkspaceAvatar.fallback(''), '01');
    expect(WorkspaceAvatar.fallback('a'), '02');
  });

  testWidgets('pasting uses what is on the clipboard and says when it is no pairing link', (tester) async {
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async => call.method == 'Clipboard.getData' ? {'text': 'hello'} : null,
    );
    await tester.pumpWidget(
      const ProviderScope(
        child: MediaQuery(data: MediaQueryData(size: Size(400, 900)), child: Directionality(textDirection: TextDirection.ltr, child: PairPage())),
      ),
    );
    await tester.tap(find.text('Paste a pairing link'));
    await tester.pumpAndSettle();
    expect(find.text('This is not a Ubyss pairing code'), findsOneWidget);
  });
}
