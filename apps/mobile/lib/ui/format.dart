String money(double usd) {
  if (usd == 0) return r'$0.00';
  // An amount too small to show is said, not printed as zeros.
  if (usd.abs() < 0.00005) return r'under $0.0001';
  if (usd.abs() < 0.01) return '\$${usd.toStringAsFixed(4)}';
  return '\$${usd.toStringAsFixed(2)}';
}

/// A budget: whole dollars without the zeros.
String limit(double usd) => usd == usd.roundToDouble() ? '\$${usd.toStringAsFixed(0)}' : money(usd);

const _days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const _months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

int daysBefore(DateTime at, DateTime now) => DateTime.utc(now.year, now.month, now.day).difference(DateTime.utc(at.year, at.month, at.day)).inDays;

/// "now", "12 min", "3 h", "Tue", "4 Dec": how long ago, short enough for the end of a row.
String since(DateTime at, [DateTime? from]) {
  final now = from ?? DateTime.now();
  final s = now.difference(at).inSeconds;
  if (s < 45) return 'now';
  if (s < 3600) return '${(s / 60).round().clamp(1, 59)} min';
  if (s < 86400 && daysBefore(at, now) == 0) return '${(s / 3600).round()} h';
  if (daysBefore(at, now) < 7) return _days[at.weekday - 1];
  return '${at.day} ${_months[at.month - 1]}${at.year == now.year ? '' : ' ${at.year}'}';
}

/// The part of a long list a date belongs to.
String dayGroup(DateTime at, [DateTime? from]) {
  final now = from ?? DateTime.now();
  final days = daysBefore(at, now);
  if (days <= 0) return 'Today';
  if (days == 1) return 'Yesterday';
  if (days < 7) return 'This week';
  if (at.year == now.year && at.month == now.month) return 'Earlier this month';
  return at.year == now.year ? _months[at.month - 1] : '${_months[at.month - 1]} ${at.year}';
}

String duration(Duration d) {
  final s = d.inMilliseconds / 1000;
  if (s < 1) return '${d.inMilliseconds.clamp(0, 999)} ms';
  if (s < 10) return '${s.toStringAsFixed(1)} s';
  if (s < 60) return '${s.round()} s';
  final m = d.inMinutes;
  if (m < 60) return '$m min${d.inSeconds % 60 > 0 ? ' ${d.inSeconds % 60} s' : ''}';
  if (d.inHours < 48) return '${d.inHours} h${m % 60 > 0 ? ' ${m % 60} min' : ''}';
  return '${d.inDays} days';
}

String bytes(int n) => n < 1024 ? '$n B' : n < 1048576 ? '${(n / 1024).round()} KB' : '${(n / 1048576).toStringAsFixed(1)} MB';

/// "check_prices" reads "Check prices"; "research~2" is the second call made while doing "research".
String stepLabel(String key) {
  final [base, ...rest] = key.split('~');
  final words = base.replaceAll('_', ' ');
  final label = words.isEmpty ? words : words[0].toUpperCase() + words.substring(1);
  return rest.isEmpty ? label : '$label, call ${rest.first}';
}

String greeting([DateTime? now]) {
  final h = (now ?? DateTime.now()).hour;
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

String plural(int n, String one) => '$n $one${n == 1 ? '' : 's'}';

/// Markdown as one quiet line for a row.
String plain(String markdown) => markdown
    .replaceAll(RegExp(r'```[\s\S]*?```'), ' ')
    .replaceAllMapped(RegExp(r'!?\[([^\]]*)\]\([^)]*\)'), (m) => m[1]!)
    .replaceAll(RegExp(r'^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+', multiLine: true), '')
    .replaceAll(RegExp(r'[*_`~|]+'), '')
    .replaceAll(RegExp(r'\s+'), ' ')
    .trim();
