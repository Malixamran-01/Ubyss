import 'api.dart';

// Only the fields the app shows. Each reads what the server sends and ignores the rest, so an app that has not
// been updated keeps working with a newer Ubyss.

double _num(Object? v) => (v as num?)?.toDouble() ?? 0;
int _int(Object? v) => (v as num?)?.toInt() ?? 0;
DateTime? _at(Object? v) => v is String ? DateTime.tryParse(v)?.toLocal() : null;

class Me {
  Me(this.id, this.name, this.email, this.orgName, this.role, this.permissions);
  final String id, name, email, orgName, role;
  final Set<String> permissions;

  factory Me.fromJson(Json j) {
    final user = j['user']! as Json;
    return Me(
      user['id']! as String,
      user['name'] as String? ?? '',
      user['email'] as String? ?? '',
      (j['org'] as Json?)?['name'] as String? ?? '',
      j['role'] as String? ?? '',
      {...(j['permissions'] as List<Object?>? ?? const []).whereType<String>()},
    );
  }

  bool can(String permission) => permissions.contains(permission);

  /// The first word of the name, unless the name is only an email address.
  String get firstName => name.contains('@') ? '' : name.trim().split(RegExp(r'\s+')).first;
}

enum InboxKind { approval, question, result, problem, budget }

class InboxItem {
  InboxItem.fromJson(Json j)
    : id = j['id']! as String,
      kind = InboxKind.values.asNameMap()[j['kind']] ?? InboxKind.result,
      workspaceId = j['workspaceId'] as String?,
      workspaceName = j['workspaceName'] as String?,
      runId = j['runId'] as String?,
      approvalId = j['approvalId'] as String?,
      title = j['title'] as String? ?? '',
      body = j['body'] as String? ?? '',
      resolved = j['resolved'] == true,
      unread = j['readAt'] == null,
      cursor = '${j['createdAt']}|${j['id']}',
      createdAt = _at(j['createdAt']) ?? DateTime.now();

  final String id;
  final InboxKind kind;
  final String? workspaceId, workspaceName, runId, approvalId;
  final String title, body;

  /// Where the page after this item starts. The server's own text: a parsed date would lose its last digits.
  final String cursor;
  final bool resolved, unread;
  final DateTime createdAt;

  /// Titles read "Approve the brief: Heat pumps": what is asked, then the task.
  String? get ask => title.contains(': ') ? title.substring(0, title.indexOf(': ')) : null;
  String get task => title.contains(': ') ? title.substring(title.indexOf(': ') + 2) : title;

  bool get waits => !resolved && approvalId != null && (kind == InboxKind.approval || kind == InboxKind.question);

  /// A rule asks before a step uses something. The task itself says so for certain; the title is enough for a row.
  bool get isPermission => kind == InboxKind.approval && (ask?.startsWith('Allow ') ?? false);
}

class InboxCounts {
  InboxCounts.fromJson(Json j)
    : all = _int(j['all']),
      needs = _int(j['needs']),
      done = _int(j['done']),
      problems = _int(j['problems']),
      attention = _int(j['attention']),
      unread = _int(j['unread']);
  final int all, needs, done, problems, attention, unread;
}

class Workspace {
  Workspace.fromJson(Json j)
    : id = j['id']! as String,
      name = j['name'] as String? ?? '',
      folder = j['folder'] as String? ?? '',
      avatar = j['avatar'] as String?,
      spent = _num(j['monthSpendUsd']),
      budget = _num(j['budgetMonthUsd']),
      waiting = _int(j['waitingTasks']),
      running = _int(j['runningTasks']),
      taskTypes = [
        for (final t in j['taskTypes'] as List<Object?>? ?? const []) TaskType.fromJson(t! as Json),
      ],
      yourRole = j['yourRole'] as String?;

  final String id, name, folder;
  final String? avatar, yourRole;
  final double spent, budget;
  final int waiting, running;

  /// Only when one workspace was asked for.
  final List<TaskType> taskTypes;
}

class TaskType {
  TaskType.fromJson(Json j)
    : id = j['id']! as String,
      name = j['name'] as String? ?? '',
      description = j['description'] as String? ?? '',
      steps = (j['steps'] as List<Object?>? ?? const []).length,
      fields = [for (final f in j['inputFields'] as List<Object?>? ?? const []) BriefField.fromJson(f! as Json)];
  final String id, name, description;
  final int steps;
  final List<BriefField> fields;
}

enum FieldKind { text, longtext, file, number, email, url, date, select, checkbox }

class BriefField {
  BriefField.fromJson(Json j)
    : key = j['key']! as String,
      label = j['label'] as String? ?? '',
      kind = FieldKind.values.asNameMap()[j['type']] ?? FieldKind.text,
      required = j['required'] != false,
      placeholder = j['placeholder'] as String?,
      help = j['help'] as String?,
      initial = j['default'] as String?,
      options = [...(j['options'] as List<Object?>? ?? const []).whereType<String>()];
  final String key, label;
  final FieldKind kind;
  final bool required;
  final String? placeholder, help, initial;
  final List<String> options;
}

enum RunStatus {
  queued,
  running,
  waiting,
  succeeded,
  failed,
  cancelled;

  bool get live => this == queued || this == running || this == waiting;
}

class Run {
  Run.fromJson(Json j)
    : id = j['id']! as String,
      workspaceId = j['workspaceId']! as String,
      workspaceName = j['workspaceName'] as String? ?? '',
      title = j['title'] as String? ?? '',
      typeName = j['taskTypeName'] as String? ?? '',
      status = RunStatus.values.asNameMap()[j['status']] ?? RunStatus.running,
      cost = _num(j['costUsd']),
      budget = _num(j['budgetUsd']),
      createdAt = _at(j['createdAt']) ?? DateTime.now(),
      cursor = '${j['createdAt']}|${j['id']}',
      finishedAt = _at(j['finishedAt']),
      error = j['error'] as String?,
      stepsTotal = _int(j['stepsTotal']),
      stepsDone = _int(j['stepsDone']),
      currentStep = j['currentStep'] as String?,
      held = j['held'] != null,
      createdBy = (j['createdBy'] as Json?)?['name'] as String?,
      createdById = (j['createdBy'] as Json?)?['id'] as String?,
      output = j['output'] as String?,
      files = _files(j['files']),
      brief = {
        for (final MapEntry(:key, :value) in (j['brief'] as Json? ?? const <String, Object?>{}).entries)
          if (value is String && value.isNotEmpty) key: value,
      },
      steps = [for (final s in j['steps'] as List<Object?>? ?? const []) RunStep.fromJson(s! as Json)],
      planned = [
        for (final n in (j['graph'] as Json?)?['nodes'] as List<Object?>? ?? const [])
          if (n case {'key': final String key}) key,
      ];

  final String id, workspaceId, workspaceName, title, typeName, cursor;
  final RunStatus status;
  final double cost, budget;
  final DateTime createdAt;
  final DateTime? finishedAt;
  final String? error, currentStep, createdBy, createdById;
  final int stepsTotal, stepsDone;
  final bool held;

  /// Only when one task was asked for.
  final String? output;
  final List<RunFile> files;
  final Map<String, String> brief;
  final List<RunStep> steps;

  /// Every step of the workflow, by key, in order.
  final List<String> planned;

  /// The steps no run of has begun.
  List<String> get ahead => [for (final k in planned) if (!steps.any((s) => s.key == k)) k];

  /// Where it failed. Only when one task was asked for.
  RunStep? get failedAt => status == RunStatus.failed ? current.where((s) => s.status == 'failed').lastOrNull : null;

  /// The latest try of each step, in order: earlier tries a change replaced are history.
  List<RunStep> get current => [
    for (final s in steps)
      if (s.status != 'superseded' && s.status != 'not_taken') s,
  ];

  /// What waits on a person now, if anything does.
  Waiting? get waiting {
    for (final (i, s) in current.indexed) {
      if (s.status != 'waiting') continue;
      if (s.question case final q?) return Waiting(WaitKind.question, q.$1, s, prompt: q.$2);
      if (s.permissionId case final id?) return Waiting(WaitKind.permission, id, s);
      if (s.approvalId case final id? when !s.deciderBusy) {
        // The result to judge is the last thing made before the review.
        final made = current.take(i).where((x) => x.kind != 'approval' && ((x.output?.isNotEmpty ?? false) || x.files.isNotEmpty)).lastOrNull;
        return Waiting(WaitKind.review, id, s, made: made);
      }
    }
    return null;
  }
}

enum WaitKind { review, question, permission }

class Waiting {
  Waiting(this.kind, this.approvalId, this.step, {this.prompt, this.made});
  final WaitKind kind;
  final String approvalId;
  final RunStep step;
  final String? prompt;
  final RunStep? made;
}

class RunStep {
  RunStep.fromJson(Json j)
    : id = j['id']! as String,
      key = j['key'] as String? ?? '',
      kind = j['kind'] as String? ?? '',
      attempt = _int(j['attempt']),
      round = _int(j['round']),
      status = j['status'] as String? ?? 'pending',
      node = j['nodeLabel'] as String?,
      output = j['output'] as String?,
      error = j['error'] as String?,
      cost = _num(j['costUsd']),
      startedAt = _at(j['startedAt']),
      finishedAt = _at(j['finishedAt']),
      progress = [...(j['progress'] as List<Object?>? ?? const []).whereType<String>()],
      question = switch (j['question']) {
        {'approvalId': final String id, 'prompt': final String prompt} => (id, prompt),
        _ => null,
      },
      permissionId = (j['permission'] as Json?)?['approvalId'] as String?,
      approvalId = (j['approval'] as Json?)?['approvalId'] as String?,
      deciderBusy = (j['decider'] as Json?)?['state'] == 'deciding',
      files = _files(j['files']);

  final String id, key, kind, status;
  final int attempt, round;
  final String? node, output, error, permissionId, approvalId;
  final double cost;
  final DateTime? startedAt, finishedAt;
  final List<String> progress;
  final (String, String)? question;
  final bool deciderBusy;
  final List<RunFile> files;

  Duration? get took => startedAt == null ? null : (finishedAt ?? DateTime.now()).difference(startedAt!);
}

List<RunFile> _files(Object? list) => [for (final f in list as List<Object?>? ?? const []) RunFile.fromJson(f! as Json)];

class RunFile {
  RunFile.fromJson(Json j)
    : id = j['id']! as String,
      name = j['name'] as String? ?? '',
      kind = j['kind'] as String? ?? 'file',
      bytes = _int(j['bytes']);
  final String id, name, kind;
  final int bytes;
}

class Estimate {
  Estimate.fromJson(Json j)
    : median = _num(j['medianUsd']),
      high = _num(j['p90Usd']),
      known = j['confidence'] != 'none',
      seconds = (j['medianSeconds'] as num?)?.round();
  final double median, high;
  final bool known;
  final int? seconds;
}
