import 'package:material_ui/material_ui.dart';

import '../api.dart';
import '../call.dart';
import '../ui.dart';
import '../util.dart';
import '../web.dart';
import 'crm.dart';
import 'leads.dart';
import 'quotes.dart';
import 'team.dart';

const sources = {
  'whatsapp': 'WhatsApp',
  'phone': 'Phone call',
  'walk_in': 'Walk-in',
  'referral': 'Referral',
  'social': 'Social media',
  'website': 'Website',
  'ebay': 'eBay',
  'marketplace': 'Dubizzle / marketplace',
  'other': 'Other',
};
const interests = {'hot': 'Hot', 'warm': 'Warm', 'cold': 'Cold'};
const activities = {'call': 'Call', 'whatsapp': 'WhatsApp', 'visit': 'Visit', 'email': 'Email', 'note': 'Note'};
String customerName(J c) => [c.s('name'), c.s('company'), c.s('phone'), 'No name'].firstWhere((x) => x.isNotEmpty);

class CustomerPage extends StatefulWidget {
  const CustomerPage(this.id, {super.key});
  final String id;
  @override
  State<CustomerPage> createState() => _CustomerPageState();
}

class _CustomerPageState extends State<CustomerPage> {
  final live = GlobalKey<LiveState>();
  late final path = '/customers/${widget.id}';

  void show(J customer) {
    final data = live.currentState?.data ?? {};
    // only the page itself carries the WATI link, not the answer to a change
    final link = data.m('customer').s('chatLink');
    live.currentState?.put({...data, 'customer': {...customer, if (customer.s('chatLink').isEmpty) 'chatLink': link}});
  }
  Future<bool> patch(J body, String ok) => attempt(() async => show((await api.patch(path, body)).m('customer')), ok: ok);

  Future<void> edit(J c) async {
    const labels = {'name': 'Name', 'company': 'Company', 'phone': 'Phone', 'otherPhone': 'Other phone', 'email': 'Email', 'city': 'City', 'address': 'Address', 'lookingFor': 'Looking for', 'notes': 'Notes'};
    final r = await editFields(context, 'Customer details', {for (final l in labels.entries) l.key: (l.value, c.s(l.key))});
    if (r != null && r.isNotEmpty) await patch(r, 'Saved');
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: const Text('Customer'),
      actions: [IconButton(tooltip: 'All details and cars', icon: const Icon(Icons.open_in_browser), onPressed: () => openWeb(context, '/customers/${widget.id}', 'Customer'))],
    ),
    body: SafeArea(
      child: Live(
        path,
        key: live,
        builder: (context, d, _) {
          final c = d.m('customer'), messages = d.l('messages'), quotes = d.l('quotes'), leads = d.l('leads');
          final (stage, color) = stageOf(c.s('stage'));
          final late = c.s('followUpOn').isNotEmpty && c.s('followUpOn').compareTo(d.s('today')) < 0;
          return PageList([
            Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(customerName(c), style: T.h1),
                      Text(joined([c.s('phone'), c.s('city')]), style: T.small),
                      const SizedBox(height: 6),
                      Wrap(spacing: 6, children: [Tag(stage, color: color), if (c.s('availability').isNotEmpty) Tag(availOf(c.s('availability')).$1, color: availOf(c.s('availability')).$2), if (c.b('doNotCall')) const Tag('Do not call', color: C.red)]),
                    ],
                  ),
                ),
                if (!c.b('doNotCall')) CallButton(c.s('phone'), name: customerName(c)),
              ],
            ),
            const SizedBox(height: 14),
            Row(
              children: [
                if (c.s('chatLink').isNotEmpty || c.s('waNumber').isNotEmpty) ...[
                  Expanded(
                    child: FilledButton.icon(
                      style: FilledButton.styleFrom(backgroundColor: C.green),
                      icon: const Icon(Icons.chat_outlined, size: 18),
                      label: Text(c.s('chatLink').isNotEmpty ? 'WATI chat' : 'WhatsApp'),
                      onPressed: () => c.s('chatLink').isNotEmpty ? openChat(c.s('chatLink'), customerName(c)) : openOutside('https://wa.me/${c.s('waNumber')}'),
                    ),
                  ),
                  const SizedBox(width: 10),
                ],
                Expanded(
                  child: Act(
                    'Quotation',
                    () => attempt(() async {
                      final r = await api.post('/quotes', {'customerId': widget.id});
                      if (context.mounted) openWeb(context, '/quotes/${r.m('quote').s('id')}', 'Quotation');
                    }),
                    icon: Icons.description_outlined,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 14),
            LogCard(path: path, saved: show),
            Panel(
              title: 'Deal',
              child: Column(
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: OutlinedButton(
                          onPressed: () async {
                            final change = await askStage(context, c.s('stage'));
                            if (change != null) await patch(change, 'Moved to ${stageNames[change['stage']]}');
                          },
                          child: Text('Stage: $stage', overflow: TextOverflow.ellipsis),
                        ),
                      ),
                    ],
                  ),
                  if (c.s('lostReason').isNotEmpty) Field('Why lost', c.s('lostReason')),
                  const SizedBox(height: 10),
                  Row(
                    children: [
                      Expanded(
                        child: Choice(label: 'Agent', value: c.s('assignee'), options: agentOptions('Nobody', c.s('assignee')), onPick: (v) => patch({'assignee': v}, v.isEmpty ? 'Unassigned' : 'Assigned to $v')),
                      ),
                      const SizedBox(width: 10),
                      Expanded(child: Choice(label: 'Interest', value: c.s('interest'), options: interests, onPick: (v) => patch({'interest': v}, 'Saved'))),
                    ],
                  ),
                  const SizedBox(height: 10),
                  DayField(
                    label: late ? 'Follow up (missed)' : 'Follow up on',
                    value: c.s('followUpOn'),
                    onPick: (v) => patch({'followUpOn': v, if (v.isEmpty) 'followUpNote': ''}, v.isEmpty ? 'Follow-up removed' : 'Follow up on ${dayText(v)}'),
                  ),
                  if (c.s('followUpNote').isNotEmpty) Field('Follow-up note', c.s('followUpNote')),
                ],
              ),
            ),
            Panel(
              title: 'Details',
              action: 'Edit',
              onAction: () => edit(c),
              child: Column(
                children: [
                  Field('Looking for', c.s('lookingFor')),
                  for (final v in c.l('vehicles')) Field('Car', joined([carOf(v), v.s('vin')])),
                  if (c.s('stockNote').isNotEmpty) Field('Stock check', c.s('stockNote')),
                  Field('Came from', joined([sources[c.s('source')] ?? c.s('source'), c.s('adSource')])),
                  if (c.s('company').isNotEmpty) Field('Company', c.s('company')),
                  if (c.s('email').isNotEmpty) Field('Email', c.s('email')),
                  if (c.s('address').isNotEmpty) Field('Address', c.s('address')),
                  Field('Notes', c.s('notes')),
                ],
              ),
            ),
            if (quotes.isNotEmpty)
              Panel(
                title: 'Quotations (${quotes.length})',
                flush: true,
                child: Rows([
                  for (final x in quotes)
                    ListTile(
                      title: Text(joined([x.s('number'), money(x.n('total'), x.s('currency'))]), style: T.name),
                      subtitle: Text(joined([x.s('firstItem'), dateTime(x['createdAt'])]), style: T.small, maxLines: 1, overflow: TextOverflow.ellipsis),
                      trailing: QuoteTag(x.s('status')),
                      onTap: () => go(context, QuotePage(x.s('id'))),
                    ),
                ]),
              ),
            if (leads.isNotEmpty)
              Panel(
                title: 'WhatsApp requests (${leads.length})',
                flush: true,
                child: Rows([
                  for (final l in leads)
                    ListTile(
                      title: Text([joined([l.s('request'), l.s('vehicle')]), 'Request'].firstWhere((x) => x.isNotEmpty), style: T.body, maxLines: 2, overflow: TextOverflow.ellipsis),
                      subtitle: Text(joined([leadStatus[l.s('status')] ?? '', timeAgo(l['at'])]), style: T.small),
                      trailing: Tag(availOf(l.s('availability')).$1, color: availOf(l.s('availability')).$2),
                      onTap: () => go(context, LeadPage(l.s('id'))),
                    ),
                ]),
              ),
            Panel(title: 'History', flush: true, child: Rows([for (final a in c.l('activities').take(40)) activity(a)], empty: 'Nothing logged yet.')),
            if (messages.isNotEmpty)
              Panel(
                title: 'Their messages (${messages.length})',
                flush: true,
                child: Rows([for (final m in messages.take(30)) ListTile(title: Text(m.s('text'), style: T.body), subtitle: Text(dateTime(m['at']), style: T.small))]),
              ),
          ]);
        },
      ),
    ),
  );

  Widget activity(J a) {
    final moved = a.s('type') == 'stage';
    return ListTile(
      dense: true,
      leading: Icon(
        switch (a.s('type')) {
          'call' => Icons.phone_outlined,
          'whatsapp' => Icons.chat_outlined,
          'visit' => Icons.place_outlined,
          'email' => Icons.mail_outline,
          'stage' => Icons.swap_horiz,
          _ => Icons.notes,
        },
        size: 20,
        color: C.soft,
      ),
      title: Text(moved ? '${stageNames[a.s('from')] ?? a.s('from')} to ${stageNames[a.s('to')] ?? a.s('to')}${a.s('text').isEmpty ? '' : ': ${a.s('text')}'}' : a.s('text'), style: T.body),
      subtitle: Text(joined([a.s('by'), dateTime(a['at'])]), style: T.small),
    );
  }
}

class LogCard extends StatefulWidget {
  const LogCard({super.key, required this.path, required this.saved});
  final String path;
  final void Function(J customer) saved;
  @override
  State<LogCard> createState() => _LogCardState();
}

class _LogCardState extends State<LogCard> {
  final text = TextEditingController();
  String type = 'call', next = '';
  @override
  void dispose() {
    text.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Panel(
    title: 'What happened?',
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Wrap(spacing: 8, children: [for (final a in activities.entries) ChoiceChip(showCheckmark: false, label: Text(a.value), selected: type == a.key, onSelected: (_) => setState(() => type = a.key))]),
        const SizedBox(height: 8),
        TextField(controller: text, minLines: 2, maxLines: 5, textCapitalization: TextCapitalization.sentences, decoration: const InputDecoration(hintText: 'e.g. Sent the price, he will decide tomorrow')),
        const SizedBox(height: 10),
        DayField(label: 'Next follow-up', value: next, onPick: (d) => setState(() => next = d)),
        const SizedBox(height: 10),
        Act('Save to the log', () async {
          final said = text.text.trim();
          if (said.isEmpty) return toast('Write what happened first', error: true);
          final ok = await attempt(
            () async => widget.saved((await api.post('${widget.path}/activities', {'type': type, 'text': said, if (next.isNotEmpty) ...{'followUpOn': next, 'followUpNote': ''}})).m('customer')),
            ok: next.isEmpty ? 'Saved to the log' : 'Saved, follow up on ${dayText(next)}',
          );
          if (!ok || !mounted) return;
          text.clear();
          setState(() => next = '');
        }, main: true),
      ],
    ),
  );
}
