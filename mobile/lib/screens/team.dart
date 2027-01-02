import 'package:material_ui/material_ui.dart';

import '../api.dart';
import '../call.dart';
import '../ui.dart';
import '../util.dart';
import '../web.dart';
import 'customer.dart';
import 'dashboard.dart';
import 'home.dart';

const _order = ['late', 'missed', 'due', 'active', 'no_checkout', 'out', 'upcoming', 'off'];
const _green = Color(0xFF10B981);

/// A person's status, and for those who are checked in whether they are working in WATI.
(String, Color) looksOf(J p) {
  final wati = p.m('wati');
  if (p.s('status') == 'active') {
    switch (wati.s('state')) {
      case 'idle':
        final since = [date(wati['lastAt']), date(p.l('periods').lastOrNull?['in'])].nonNulls.fold(DateTime(2000), (a, b) => b.isAfter(a) ? b : a);
        return ('Not active, ${duration(DateTime.now().difference(since).inMinutes)}', C.amber);
      case 'quiet':
        return ('Active, nobody waiting', _green);
      case 'unlinked':
        return ('Not seen in WATI yet', C.amber);
      case 'unknown':
        return ('Checked in', _green);
    }
  }
  return switch (p.s('status')) {
    'active' => ('Active', _green),
    'out' => ('Checked out', C.soft),
    'no_checkout' => ("Didn't check out", C.amber),
    'upcoming' => ('Not started', C.soft),
    'due' => ('Expected now', C.blue),
    'late' => ('Not checked in', C.red),
    'missed' => ("Didn't come", C.red),
    _ => ('Day off', C.soft),
  };
}

List<J> sorted(List<J> people) => [...people]
  ..sort((a, b) {
    final x = _order.indexOf(a.s('status')) - _order.indexOf(b.s('status'));
    return x != 0 ? x : a.s('name').compareTo(b.s('name'));
  });

class TeamNow extends StatelessWidget {
  const TeamNow({super.key});
  @override
  Widget build(BuildContext context) => Live(
    '/team',
    every: 30,
    inline: true,
    builder: (context, d, live) => Panel(
      title: 'Team now',
      action: 'Open Team',
      onAction: () => HomeNav.of(context)('Team'),
      flush: true,
      child: Rows([
        for (final s in d.l('shifts'))
          Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(child: Text(shiftLabel[s.s('key')] ?? '', style: T.name)),
                    Text('${s.l('people').where((p) => p.s('status') == 'active').length} of ${s.l('people').length} checked in', style: T.small),
                  ],
                ),
                const SizedBox(height: 6),
                if (s.l('people').isEmpty) const Text('Nobody is in this shift yet.', style: T.small),
                for (final p in sorted(s.l('people')))
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 4),
                    child: Row(
                      children: [
                        Icon(Icons.circle, size: 9, color: looksOf(p).$2),
                        const SizedBox(width: 9),
                        Expanded(child: Text(p.s('name'), style: T.body, overflow: TextOverflow.ellipsis)),
                        Text(looksOf(p).$1, style: T.small.copyWith(color: looksOf(p).$2 == _green ? C.green : looksOf(p).$2)),
                      ],
                    ),
                  ),
              ],
            ),
          ),
      ]),
    ),
  );
}

class TeamPage extends StatelessWidget {
  const TeamPage({super.key});
  @override
  Widget build(BuildContext context) => Live(
    '/team',
    every: 30,
    builder: (context, d, live) {
      final wati = d.m('wati');
      final shifts = d.l('shifts');
      final idle = [
        for (final s in shifts)
          for (final p in s.l('people'))
            if (p.s('status') == 'active' && p.m('wati').s('state') == 'idle') p,
      ];
      return PageList([
        if (wati.isNotEmpty && !wati.b('connected')) const Note("WATI isn't telling the Hub about replies, so activity can't be shown."),
        if (idle.isNotEmpty)
          Panel(
            title: 'Not active now',
            subtitle: 'Checked in, with customers waiting, and nothing done for a while',
            flush: true,
            child: Rows([for (final p in idle) person(context, p)]),
          ),
        Tiles([
          Tile('Customers waiting', wati.n('waiting'), color: wati.n('waiting') > 0 ? C.amber : null, hint: count(wati.n('unread'), 'unread message')),
          Tile('Promised answers', wati.n('promised'), color: wati.n('promisedDue') > 0 ? C.red : null, hint: '${wati.n('promisedDue')} overdue', onTap: () => go(context, const PromisesPage())),
        ]),
        for (final s in shifts)
          Panel(
            title: shiftLabel[s.s('key')],
            subtitle: '${clock(s['startsAt'])} to ${clock(s['endsAt'])}',
            flush: true,
            child: Rows([for (final p in sorted(s.l('people'))) person(context, p)], empty: 'Nobody is in this shift yet.'),
          ),
        if (d.l('unplaced').isNotEmpty) Panel(title: 'In no shift', child: Text(d.l('unplaced').map((p) => p.s('name')).join(', '), style: T.body)),
        Row(
          children: [
            Expanded(child: OutlinedButton(onPressed: () => openWeb(context, '/team/summary', 'Attendance summary'), child: const Text('Summary'))),
            const SizedBox(width: 10),
            Expanded(child: OutlinedButton(onPressed: () => openWeb(context, '/team/shifts', 'Shifts'), child: const Text('Shifts'))),
          ],
        ),
      ]);
    },
  );

  Widget person(BuildContext context, J p) {
    final (label, color) = looksOf(p);
    final w = p.m('wati'), last = p.l('periods').lastOrNull;
    return ExpansionTile(
      shape: const Border(),
      leading: CircleAvatar(
        radius: 19,
        backgroundColor: color.withValues(alpha: .13),
        child: Text(p.s('name').isEmpty ? '?' : p.s('name')[0].toUpperCase(), style: TextStyle(color: color == _green ? C.green : color, fontWeight: FontWeight.w700)),
      ),
      title: Text(p.s('name'), style: T.name),
      subtitle: Text(label, style: T.small.copyWith(color: color == _green ? C.green : color, fontWeight: FontWeight.w600)),
      childrenPadding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
      children: [
        Line('Checked in', clock(p['checkInAt'])),
        Line('Checked out', clock(p['checkOutAt'])),
        Line('Worked', duration(p.n('workedMin'))),
        if (p.n('lateMin') > 0) Line('Late', duration(p.n('lateMin'))),
        Line('Last used the Hub', timeAgo(p['lastSeenAt'])),
        if (w.isNotEmpty) ...[
          if (p.ss('codes').isNotEmpty) Line('Code word in WATI', p.ss('codes').join(', ')),
          Line('Last reply in WATI', timeAgo(w['lastReplyAt'])),
          Line('Replies this shift', '${w.n('replies')} to ${count(w.n('customers'), 'customer')}'),
          Line('Customers waiting', '${w.n('waiting')}'),
          Line('Promised answers', w.n('promisedDue') > 0 ? '${w.n('promised')}, ${w.n('promisedDue')} overdue' : '${w.n('promised')}'),
        ],
        for (final (key, label) in const [('phone', 'Phone'), ('computer', 'Computer')]) whereNow(label, p.m('places').m(key)),
        if (last != null)
          Align(
            alignment: Alignment.centerLeft,
            child: last['place'] != null
                ? PlaceLine(last.m('place'), before: 'Checked in at: ')
                : Text(
                    last.s('placeError') == 'denied'
                        ? "Didn't allow location"
                        : last.s('placeError').isNotEmpty
                        ? 'Location not found'
                        : 'Location not shared',
                    style: T.small,
                  ),
          ),
      ],
    );
  }
}

/// Where a device is now, or last was, while they were checked in.
Widget whereNow(String label, J p) => Padding(
  padding: const EdgeInsets.symmetric(vertical: 4),
  child: Row(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Expanded(child: Text('$label location', style: T.body)),
      Column(
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          if (p.isEmpty) const Text('Not shared yet', style: T.small),
          if (p['at'] != null) ...[PlaceLine(p), Text(timeAgo(p['at']), style: T.small)],
          if (p.s('error').isNotEmpty) Text('${p.s('error') == 'denied' ? 'Location blocked' : 'Location not found'}, ${timeAgo(p['errorAt'])}', style: T.small.copyWith(color: C.amber)),
        ],
      ),
    ],
  ),
);

class AlertsPage extends StatelessWidget {
  const AlertsPage({super.key});
  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Team alerts')),
    body: Live(
      '/team/alerts',
      every: 30,
      builder: (context, d, live) {
        final alerts = d.l('alerts'), seenAt = date(d['seenAt']);
        if (alerts.isEmpty) return const PageList([Blank('No alerts', text: 'Nothing happened in the last three days.')]);
        return PageList([
          if (d.n('unread') > 0)
            Align(
              alignment: Alignment.centerRight,
              child: TextButton(
                onPressed: () => attempt(() async {
                  await api.post('/team/alerts/seen', {'until': d.s('now')});
                  await live.reload();
                }),
                child: const Text('Mark all as read'),
              ),
            ),
          Panel(
            flush: true,
            child: Rows([
              for (final a in alerts)
                ListTile(
                  leading: Icon(
                    a.s('kind') == 'in' ? Icons.login : Icons.schedule,
                    color: switch (a.s('kind')) {
                      'in' => C.green,
                      'late_in' => C.amber,
                      _ => C.red,
                    },
                  ),
                  title: Text(
                    '${a.s('name')} ${switch (a.s('kind')) {
                      'in' => 'checked in',
                      'late_in' => 'checked in ${duration(a.n('lateMin'))} late',
                      'not_in' => "hasn't checked in",
                      _ => "didn't come",
                    }}',
                    style: T.body.copyWith(color: C.ink, fontWeight: seenAt == null || (date(a['at'])?.isAfter(seenAt) ?? false) ? FontWeight.w600 : null),
                  ),
                  subtitle: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [Text('${shiftLabel[a.s('shift')]} · ${clock(a['at'])}, ${timeAgo(a['at'])}', style: T.small), if (a['place'] != null) PlaceLine(a.m('place'))],
                  ),
                ),
            ]),
          ),
        ]);
      },
    ),
  );
}

/// Customers who were told "we will let you know" and heard nothing since.
class PromiseRows extends StatelessWidget {
  const PromiseRows(this.promises, {super.key, required this.live, this.showBy = false});
  final List<J> promises;
  final LiveState live;
  final bool showBy;
  @override
  Widget build(BuildContext context) => Rows([
    for (final p in promises)
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 8, 8),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            InkWell(
              onTap: p['customerId'] == null ? null : () => go(context, CustomerPage(p.s('customerId'))),
              child: Row(
                children: [
                  Flexible(child: Text(p.s('name'), style: T.name, overflow: TextOverflow.ellipsis)),
                  const SizedBox(width: 8),
                  if (p.b('due')) const Tag('Answer now', color: C.red),
                ],
              ),
            ),
            Text('“${p.s('text')}”', style: T.body, maxLines: 2, overflow: TextOverflow.ellipsis),
            Text(joined([if (showBy) p.s('by'), 'Promised ${timeAgo(p['promisedAt'])}']), style: T.small),
            Row(
              children: [
                if (p.s('chatLink').isNotEmpty)
                  TextButton.icon(onPressed: () => openChat(p.s('chatLink'), p.s('name')), icon: const Icon(Icons.chat_outlined, size: 18), label: const Text('Open chat')),
                CallButton(p.s('phone'), name: p.s('name')),
                const Spacer(),
                TextButton(
                  onPressed: () => attempt(() async {
                    await api.post('/team/promises/${p.s('id')}/done');
                    await live.reload();
                  }, ok: '${p.s('name')} is off the list'),
                  child: const Text('Answered'),
                ),
              ],
            ),
          ],
        ),
      ),
  ], empty: 'No customer is waiting for a promised answer.');
}

/// Opens the WATI chat, and tells the Hub: WATI doesn't report that itself.
void openChat(String link, String name) {
  api.post('/team/me/opened', {'name': name}).ignore();
  openOutside(link);
}

class PromisedCard extends StatelessWidget {
  const PromisedCard({super.key, this.mine = false});
  final bool mine;
  @override
  Widget build(BuildContext context) => Live(
    '/team/promises',
    inline: true,
    quiet: true,
    builder: (context, d, live) {
      final all = d.l('promises');
      if (!mine && all.isEmpty) return const SizedBox.shrink();
      return Panel(
        title: mine ? 'You promised an answer' : 'Promised an answer, still waiting',
        subtitle: 'They were told “we will let you know”',
        action: all.length > 3 ? 'All ${all.length}' : null,
        onAction: () => go(context, const PromisesPage()),
        flush: true,
        child: PromiseRows(all.take(3).toList(), live: live, showBy: !mine),
      );
    },
  );
}

class PromisesPage extends StatelessWidget {
  const PromisesPage({super.key});
  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Promised answers')),
    body: Live(
      '/team/promises',
      builder: (context, d, live) => PageList([Panel(flush: true, child: PromiseRows(d.l('promises'), live: live, showBy: api.me?.admin ?? false))]),
    ),
  );
}
