import 'package:geolocator/geolocator.dart';
import 'package:material_ui/material_ui.dart';

import '../api.dart';
import '../call.dart';
import '../location.dart';
import '../ui.dart';
import '../util.dart';
import '../web.dart';
import 'customer.dart';
import 'home.dart';
import 'team.dart';

const shiftLabel = {'morning': 'Morning shift', 'evening': 'Evening shift'};

class DashboardPage extends StatelessWidget {
  const DashboardPage({super.key});
  @override
  Widget build(BuildContext context) {
    final me = api.me!;
    final now = nowPk();
    final hello = now.hour < 5 || now.hour >= 17
        ? 'Good evening'
        : now.hour < 12
        ? 'Good morning'
        : 'Good afternoon';
    final first = me.name.trim().split(RegExp(r'\s+')).first;
    return Live(
      '/dashboard',
      builder: (context, d, live) => PageList([
        Text(first.isEmpty ? hello : '$hello, $first', style: T.h1),
        Padding(padding: const EdgeInsets.only(top: 2, bottom: 14), child: Text(dayLabel(now), style: T.small)),
        const CheckInCard(),
        ...me.admin ? adminView(context, d) : memberView(context, d),
      ]),
    );
  }

  List<Widget> memberView(BuildContext context, J d) {
    final open = HomeNav.of(context);
    final due = d.n('due') + d.n('overdue');
    return [
      Tiles([
        Tile('Waiting for my answer', d.n('waiting'), color: d.n('waiting') > 0 ? C.amber : null, onTap: () => open('CRM')),
        Tile('My follow-ups today', due, color: d.n('overdue') > 0 ? C.red : null, hint: d.n('overdue') > 0 ? '${d.n('overdue')} overdue' : 'None overdue', onTap: () => open('CRM')),
        Tile('My new leads', d.n('newLeads'), hint: d.n('unassigned') > 0 ? '${d.n('unassigned')} more without an agent' : '', onTap: () => open('Leads')),
        Tile('My contacts today', d.n('contactsToday'), hint: '${count(d.n('callsToday'), 'call')} · ${count(d.n('quotesToday'), 'quotation')}'),
      ]),
      const PromisedCard(mine: true),
      next(context, d, mine: true),
      attendance(d),
      Panel(
        title: 'My deals',
        child: Column(children: [Line('Close to win', '${d.n('closing')}'), Line('Won this month', '${d.n('wonThisMonth')}')]),
      ),
    ];
  }

  List<Widget> adminView(BuildContext context, J d) {
    final open = HomeNav.of(context);
    final agents = d.l('agents');
    return [
      Tiles([
        Tile('New leads today', d.n('leadsToday'), hint: '${d.n('leadsYesterday')} yesterday', onTap: () => open('Leads')),
        Tile(
          'Customers waiting',
          d.n('waiting'),
          color: d.n('waiting') > 0 ? C.amber : null,
          hint: d.n('unassigned') > 0 ? '${count(d.n('unassigned'), 'lead')} without an agent' : 'Every lead has an agent',
          onTap: () => open('CRM'),
        ),
        Tile('Follow-ups today', d.n('due') + d.n('overdue'), color: d.n('overdue') > 0 ? C.red : null, hint: d.n('overdue') > 0 ? '${d.n('overdue')} overdue' : 'None overdue', onTap: () => open('CRM')),
        Tile('Close to win', d.n('closing'), hint: '${d.n('wonThisMonth')} won this month', onTap: () => open('CRM')),
      ]),
      const AiTile(),
      const TeamNow(),
      const PromisedCard(),
      next(context, d),
      Panel(
        title: 'Work today',
        subtitle: '${count(d.n('contactsToday'), 'customer contact')} · ${count(d.n('callsToday'), 'call')} · ${count(d.n('quotesToday'), 'quotation')}',
        child: agents.isEmpty
            ? const Text('No customer contact logged yet today.', style: T.small)
            : Column(children: [for (final a in agents.take(8)) Line(a.s('name').isEmpty ? 'No name' : a.s('name'), count(a.n('contacts'), 'contact'))]),
      ),
      attendance(d),
      const StoresCard(),
    ];
  }

  Widget next(BuildContext context, J d, {bool mine = false}) => Panel(
    title: mine ? 'Do next' : 'Needs an answer',
    subtitle: "Overdue follow-ups first, then today's, then customers waiting",
    action: 'All',
    onAction: () => HomeNav.of(context)('CRM'),
    flush: true,
    child: Rows([
      for (final c in d.l('next'))
        ListTile(
          onTap: () => go(context, CustomerPage(c.s('id'))),
          title: Row(
            children: [
              Flexible(child: Text(c.s('name'), style: T.name, overflow: TextOverflow.ellipsis)),
              const SizedBox(width: 8),
              switch (c.s('why')) {
                'overdue' => const Tag('Overdue', color: C.red),
                'due' => const Tag('Today', color: C.blue),
                _ => const Tag('Waiting', color: C.amber),
              },
            ],
          ),
          subtitle: Text(
            [
              [c.s('why') == 'waiting' ? c.s('lastMessage') : c.s('followUpNote'), joined([c.s('lookingFor'), c.s('vehicle')])].firstWhere((x) => x.isNotEmpty, orElse: () => ''),
              joined([c.s('why') == 'waiting' ? 'Wrote ${timeAgo(c['lastInboundAt'])}' : dayText(c.s('followUpOn')), if (!mine) c.s('assignee').isEmpty ? 'Not assigned' : c.s('assignee')]),
            ].where((x) => x.isNotEmpty).join('\n'),
            style: T.small,
            maxLines: 3,
            overflow: TextOverflow.ellipsis,
          ),
          trailing: CallButton(c.s('phone'), name: c.s('name')),
        ),
    ], empty: 'Nothing is waiting.'),
  );

  Widget attendance(J d) {
    final a = d.m('attendance');
    final days = a.l('days');
    if (days.isEmpty) return const SizedBox.shrink();
    const colors = {'on_time': Color(0xFF10B981), 'late': Color(0xFFFBBF24), 'missed': Color(0xFFF43F5E)};
    return Panel(
      title: 'My attendance, last 30 days',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Line('On time', '${a.n('onTime')} of ${a.n('expected')}'),
          Line('Late', '${a.n('late')}'),
          Line("Didn't come", '${a.n('missed')}'),
          const SizedBox(height: 10),
          Wrap(
            spacing: 4,
            runSpacing: 4,
            children: [
              for (final x in days)
                Tooltip(
                  message: dayLabel(x.s('day')),
                  child: Container(width: 6, height: 20, decoration: BoxDecoration(color: colors[x.s('result')] ?? C.line, borderRadius: BorderRadius.circular(4))),
                ),
            ],
          ),
          const SizedBox(height: 6),
          const Text('Green: on time. Yellow: late. Red: didn\'t come.', style: T.small),
        ],
      ),
    );
  }
}

class Line extends StatelessWidget {
  const Line(this.label, this.value, {super.key});
  final String label, value;
  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 4),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Expanded(child: Text(label, style: T.body)),
        const SizedBox(width: 12),
        ConstrainedBox(
          constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * .5),
          child: Text(value, style: T.body.copyWith(fontWeight: FontWeight.w600, color: C.ink), textAlign: TextAlign.right),
        ),
      ],
    ),
  );
}

/// This month's AI cost; the details are on the website's page.
class AiTile extends StatelessWidget {
  const AiTile({super.key});
  @override
  Widget build(BuildContext context) => Live(
    '/dashboard/ai',
    inline: true,
    quiet: true,
    builder: (context, d, _) => Panel(
      flush: true,
      child: ListTile(
        onTap: () => openWeb(context, '/dashboard/ai', 'AI usage and models'),
        title: const Text('AI usage this month', style: T.small),
        subtitle: Text('\$${d.n('totalUsd').toStringAsFixed(2)}', style: T.h1),
        trailing: Row(mainAxisSize: MainAxisSize.min, children: [Text(count(d.n('calls'), 'answer'), style: T.small), const Icon(Icons.chevron_right, color: C.soft)]),
      ),
    ),
  );
}

class Tile {
  const Tile(this.label, this.value, {this.hint = '', this.color, this.onTap});
  final String label, hint;
  final num value;
  final Color? color;
  final VoidCallback? onTap;
}

/// Numbers, two in a row.
class Tiles extends StatelessWidget {
  const Tiles(this.tiles, {super.key});
  final List<Tile> tiles;
  @override
  Widget build(BuildContext context) => Column(
    children: [
      for (var i = 0; i < tiles.length; i += 2)
        IntrinsicHeight(
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              for (final t in tiles.skip(i).take(2)) ...[
                if (t != tiles[i]) const SizedBox(width: 12),
                Expanded(
                  child: Container(
                    margin: const EdgeInsets.only(bottom: 12),
                    clipBehavior: Clip.antiAlias,
                    decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(14), border: Border.all(color: C.line)),
                    child: Material(
                      color: Colors.transparent,
                      child: InkWell(
                        onTap: t.onTap,
                        child: Padding(
                          padding: const EdgeInsets.all(14),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(t.label, style: T.small),
                              const SizedBox(height: 4),
                              Text('${t.value}', style: TextStyle(fontSize: 26, fontWeight: FontWeight.w600, color: t.color ?? C.ink)),
                              if (t.hint.isNotEmpty) Text(t.hint, style: T.small),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ],
            ],
          ),
        ),
    ],
  );
}

class StoresCard extends StatelessWidget {
  const StoresCard({super.key});
  @override
  Widget build(BuildContext context) => Live(
    '/stores',
    inline: true,
    quiet: true,
    builder: (context, d, live) {
      final stores = d.l('stores').where((s) => s.s('purpose') != 'service').toList();
      if (stores.isEmpty) return const SizedBox.shrink();
      return Panel(
        title: 'eBay stores',
        action: 'All stores',
        onAction: () => openWeb(context, '/stores', 'All stores'),
        flush: true,
        child: Rows([
          for (final s in stores)
            ListTile(
              title: Text(s.s('name'), style: T.name),
              subtitle: Text(
                s['connectionRejectedAt'] != null
                    ? 'Reconnect needed'
                    : joined(['${s.m('counts').n('ordersToday')} orders today', '${s.m('counts').n('awaitingShipment')} to ship', '${s.m('counts').n('unreadMessages')} unread', '${s.m('counts').n('openReturns')} returns']),
                style: s['connectionRejectedAt'] != null ? T.small.copyWith(color: C.red) : T.small,
              ),
              trailing: const Icon(Icons.chevron_right, color: C.soft),
              onTap: () => openWeb(context, '/stores/${s.s('id')}', s.s('name')),
            ),
        ]),
      );
    },
  );
}

/// Where the phone is, asking first. Never fails: a "no" is an answer too.
Future<J> findPlace() async {
  try {
    if (!await Geolocator.isLocationServiceEnabled()) return {'error': 'unavailable'};
    var p = await Geolocator.checkPermission();
    if (p == LocationPermission.denied) p = await Geolocator.requestPermission();
    if (p == LocationPermission.denied || p == LocationPermission.deniedForever) return {'error': 'denied'};
    final at = await Geolocator.getCurrentPosition(locationSettings: const LocationSettings(accuracy: LocationAccuracy.high, timeLimit: Duration(seconds: 25)));
    return {'lat': at.latitude, 'lng': at.longitude, 'accuracy': at.accuracy.round().clamp(0, 100000000)};
  } catch (_) {
    return {'error': 'unavailable'};
  }
}

/// Check in, check out, and what is recorded. Nothing for admins who are in no shift.
class CheckInCard extends StatefulWidget {
  const CheckInCard({super.key});
  @override
  State<CheckInCard> createState() => _CheckInCardState();
}

class _CheckInCardState extends State<CheckInCard> {
  final live = GlobalKey<LiveState>();
  bool locating = false;

  Future<void> sharePlace() async {
    setState(() => locating = true);
    final place = await findPlace();
    try {
      live.currentState?.put(await api.post('/team/me/place', place));
      sharing.sync();
    } catch (_) {
      live.currentState?.reload(); // checked out meanwhile
    }
    if (mounted) setState(() => locating = false);
  }

  Future<void> checkIn() => attempt(() async {
    final r = await api.post('/team/me/check-in');
    live.currentState?.put(r);
    final last = r.l('periods').lastOrNull;
    toast('Checked in at ${clock(last?['in'])}');
    // the time counts from the tap; the place follows when the phone has it
    last != null && last['place'] == null ? sharePlace() : sharing.sync();
  });

  Future<void> checkOut() async {
    if (!await confirm(context, 'Check out now?', text: 'If you come back, you can check in again.', yes: 'Check out')) return;
    await attempt(() async {
      final r = await api.post('/team/me/check-out');
      sharing.stop();
      live.currentState?.put(r);
      toast(r['closedAt'] == null ? "You weren't checked in any more" : 'Checked out at ${clock(r['closedAt'])}');
    });
  }

  @override
  Widget build(BuildContext context) => Live(
    '/team/me',
    key: live,
    inline: true,
    quiet: api.me?.admin ?? false,
    builder: (context, my, _) {
      if (my['shift'] == null) {
        if (api.me?.admin ?? false) return const SizedBox.shrink();
        return const Panel(title: "You aren't in a shift yet", child: Text('Your admin adds you to the morning or evening shift. Then you check in here.', style: T.body));
      }
      final shift = my.m('shift'), periods = my.l('periods'), last = periods.lastOrNull ?? {};
      final status = my.s('status'), working = status == 'active', next = my.s('next');
      final (title, color) = switch (status) {
        'active' => ('Checked in since ${clock(last['in'])}', const Color(0xFF10B981)),
        'out' => ('Checked out at ${clock(my['checkOutAt'])}', C.soft),
        'no_checkout' => ("You didn't check out", C.amber),
        'upcoming' => ('Your shift starts at ${clock(shift['startsAt'])}', C.soft),
        'due' => ('Your shift has started', C.blue),
        'late' => ("You haven't checked in", C.red),
        'missed' => ("You didn't check in", C.red),
        _ => ("It's your day off", C.soft),
      };
      final error = last.s('placeError');
      return Panel(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Icon(Icons.circle, size: 12, color: color),
                const SizedBox(width: 10),
                Expanded(child: Text(title, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w600, color: C.ink))),
              ],
            ),
            const SizedBox(height: 4),
            Text(
              joined([
                '${shiftLabel[shift.s('key')]}, ${clock(shift['startsAt'])} to ${clock(shift['endsAt'])}',
                if (my.n('workedMin') > 0) '${duration(my.n('workedMin'))} worked',
                if (my.n('lateMin') > 0) '${duration(my.n('lateMin'))} late',
              ]),
              style: T.small,
            ),
            const SizedBox(height: 14),
            if (working && next.isNotEmpty) ...[Act('Start ${shiftLabel[next]!.toLowerCase()}', checkIn, icon: Icons.login, main: true, color: C.green), const SizedBox(height: 8)],
            working ? Act('Check out', checkOut, icon: Icons.logout) : Act(periods.isEmpty ? 'Check in' : 'Check in again', checkIn, icon: Icons.login, main: true, color: C.green),
            const SizedBox(height: 12),
            if (my.ss('codes').isNotEmpty) ...[
              Text.rich(
                TextSpan(
                  text: 'End every WATI message with ',
                  children: [
                    TextSpan(text: my.ss('codes').join(' or '), style: const TextStyle(fontWeight: FontWeight.w700, color: C.ink)),
                    const TextSpan(text: ', so your work is counted for you.'),
                  ],
                ),
                style: T.body,
              ),
              const SizedBox(height: 8),
            ],
            if (!working)
              const Text(
                'When you check in, the app asks for your location. Until you check out, it is sent about every 5 minutes, also with the screen off. Your admin sees it with your check-in and check-out times, when you last used the Hub, and your activity in WATI: your replies and the chats you open from here.',
                style: T.small,
              )
            else if (locating)
              const Text('Finding your location…', style: T.small)
            else if (last['place'] != null)
              ListenableBuilder(
                listenable: sharing,
                builder: (context, _) => Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    PlaceLine(last.m('place'), before: 'Location at check-in: '),
                    Text(sharing.on ? 'This phone shares your location until you check out.' : 'This phone is not sharing your location now.', style: T.small.copyWith(color: sharing.on ? null : C.amber)),
                    if (!sharing.on)
                      Row(
                        children: [
                          TextButton(onPressed: sharePlace, child: const Text('Share location')),
                          TextButton(onPressed: Geolocator.openAppSettings, child: const Text('Open settings')),
                        ],
                      ),
                  ],
                ),
              )
            else ...[
              Text(
                error == 'denied'
                    ? "The app isn't allowed to use your location. Allow it in the phone's settings, then try again."
                    : error.isNotEmpty
                    ? "Your location couldn't be found. Turn on location on this phone, then try again."
                    : "Your location isn't shared yet.",
                style: T.small,
              ),
              Row(
                children: [
                  TextButton(onPressed: sharePlace, child: Text(error.isEmpty ? 'Share location' : 'Try again')),
                  if (error == 'denied') TextButton(onPressed: Geolocator.openAppSettings, child: const Text('Open settings')),
                ],
              ),
            ],
          ],
        ),
      );
    },
  );
}

class PlaceLine extends StatelessWidget {
  const PlaceLine(this.place, {super.key, this.before = ''});
  final J place;
  final String before;
  @override
  Widget build(BuildContext context) {
    final m = place.n('accuracy');
    return InkWell(
      onTap: () => openOutside('https://www.google.com/maps?q=${place['lat']},${place['lng']}'),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: Text.rich(
          TextSpan(
            text: before,
            children: [TextSpan(text: 'Map (${m < 1000 ? 'within ${m < 1 ? 1 : m.round()} m' : 'only roughly, within ${(m / 1000).round()} km'})', style: const TextStyle(color: C.brand, fontWeight: FontWeight.w600))],
          ),
          style: T.small,
        ),
      ),
    );
  }
}
