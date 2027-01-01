/// Times, dates and money as the website writes them.
library;

const _months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const _days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

DateTime? date(Object? v) => v == null ? null : DateTime.tryParse('$v');

/// Shifts are in Pakistan time, wherever the phone is.
DateTime pk(DateTime d) => d.toUtc().add(const Duration(hours: 5));
DateTime nowPk() => pk(DateTime.now());

String _clock(DateTime d) => '${d.hour % 12 == 0 ? 12 : d.hour % 12}:${'${d.minute}'.padLeft(2, '0')} ${d.hour < 12 ? 'AM' : 'PM'}';

/// "5:02 PM" in Pakistan
String clock(Object? v) => date(v) == null ? '—' : _clock(pk(date(v)!));

/// "Thu, Dec 31" for a DateTime or "2026-12-31"
String dayLabel(Object d) {
  final x = d is DateTime ? d : DateTime.parse('$d');
  return '${_days[x.weekday - 1]}, ${_months[x.month - 1]} ${x.day}';
}

/// "20 Dec 2026"
String dayText(String d) {
  final x = DateTime.tryParse(d);
  return x == null ? '' : '${x.day} ${_months[x.month - 1]} ${x.year}';
}

String isoDay(DateTime d) => '${d.year}-${'${d.month}'.padLeft(2, '0')}-${'${d.day}'.padLeft(2, '0')}';

/// "31 Dec, 5:02 PM" in the phone's own time
String dateTime(Object? v) {
  final d = date(v)?.toLocal();
  if (d == null) return '—';
  return '${d.day} ${_months[d.month - 1]}${d.year == DateTime.now().year ? '' : ' ${d.year}'}, ${_clock(d)}';
}

String timeAgo(Object? v) {
  final d = date(v);
  if (d == null) return 'never';
  final s = DateTime.now().difference(d).inSeconds;
  if (s < 60) return 'just now';
  if (s < 3600) return '${s ~/ 60}m ago';
  if (s < 86400) return '${s ~/ 3600}h ago';
  return '${s ~/ 86400}d ago';
}

/// "7 h 05 min"
String duration(num min) => min < 60 ? '${min.round()} min' : '${min ~/ 60} h ${'${(min % 60).round()}'.padLeft(2, '0')} min';

String money(num? n, [String cur = 'USD']) {
  if (n == null) return '—';
  final dp = const ['OMR', 'KWD', 'BHD'].contains(cur) ? 3 : 2;
  final parts = n.abs().toStringAsFixed(dp).split('.');
  final whole = parts[0].replaceAllMapped(RegExp(r'\B(?=(\d{3})+$)'), (_) => ',');
  return '${n < 0 ? '-' : ''}${cur == 'USD' ? r'$' : '$cur '}$whole.${parts[1]}';
}

String joined(Iterable<String> parts, [String by = ' · ']) => parts.where((p) => p.trim().isNotEmpty).join(by);
String count(num n, String one, [String? many]) => '$n ${n == 1 ? one : many ?? '${one}s'}';
