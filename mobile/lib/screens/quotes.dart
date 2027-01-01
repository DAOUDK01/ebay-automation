import 'package:material_ui/material_ui.dart';

import '../api.dart';
import '../ui.dart';
import '../util.dart';
import '../web.dart';
import 'dashboard.dart';
import 'leads.dart';

const quoteStatus = {
  'draft': ('Draft', C.soft),
  'sent': ('Sent', C.blue),
  'accepted': ('Accepted', C.brand),
  'invoiced': ('Invoiced', C.amber),
  'paid': ('Paid', C.green),
  'cancelled': ('Cancelled', C.red),
};
const paidHow = {'online': 'Paid online', 'warehouse': 'Paid at our warehouse', 'cod': 'Cash on delivery', 'transfer': 'Bank transfer'};

class QuoteTag extends StatelessWidget {
  const QuoteTag(this.status, {super.key});
  final String status;
  @override
  Widget build(BuildContext context) {
    final (label, color) = quoteStatus[status] ?? quoteStatus['draft']!;
    return Tag(label, color: color);
  }
}

class QuotesPage extends StatefulWidget {
  const QuotesPage({super.key});
  @override
  State<QuotesPage> createState() => _QuotesPageState();
}

class _QuotesPageState extends State<QuotesPage> {
  String search = '', status = '';
  int page = 1;
  final live = GlobalKey<LiveState>();

  void set(VoidCallback change) => setState(() {
    change();
    page = 1;
  });

  @override
  Widget build(BuildContext context) => Live(
    '/quotes?${q({'q': search, 'status': status, 'page': '$page'})}',
    key: live,
    builder: (context, d, _) {
      final rows = d.l('quotes');
      return PageList([
        SearchField(hint: 'Number, customer, phone, part', onSearch: (v) => set(() => search = v)),
        const SizedBox(height: 10),
        Row(
          children: [
            Expanded(
              child: Choice(label: 'Status', value: status, options: {'': 'All', for (final s in quoteStatus.entries) s.key: s.value.$1}, onPick: (v) => set(() => status = v)),
            ),
            const SizedBox(width: 10),
            Act(
              'New',
              () => attempt(() async {
                final r = await api.post('/quotes');
                if (context.mounted) openWeb(context, '/quotes/${r.m('quote').s('id')}', 'Quotation');
              }),
              icon: Icons.add,
              main: true,
            ),
          ],
        ),
        Padding(padding: const EdgeInsets.symmetric(vertical: 10, horizontal: 2), child: Text(count(d.n('total'), 'quotation'), style: T.small)),
        if (rows.isEmpty)
          const Blank('No quotations here')
        else
          Panel(
            flush: true,
            child: Rows([
              for (final x in rows)
                ListTile(
                  title: Text([x.m('customer').s('name'), x.m('customer').s('phone'), 'No customer yet'].firstWhere((s) => s.isNotEmpty), style: T.name, maxLines: 1, overflow: TextOverflow.ellipsis),
                  subtitle: Text(
                    [
                      joined([x.s('firstItem'), if (x.n('itemCount') > 1) '+${x.n('itemCount') - 1} more']),
                      joined([x.s('number'), x.s('createdBy'), dateTime(x['createdAt'])]),
                    ].where((s) => s.isNotEmpty).join('\n'),
                    style: T.small,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                  ),
                  trailing: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    crossAxisAlignment: CrossAxisAlignment.end,
                    children: [Text(money(x.n('total'), x.s('currency')), style: T.name), const SizedBox(height: 4), QuoteTag(x.s('status'))],
                  ),
                  onTap: () async {
                    await Navigator.push(context, MaterialPageRoute<void>(builder: (_) => QuotePage(x.s('id'))));
                    live.currentState?.reload();
                  },
                ),
            ]),
          ),
        Pager(page: d.n('page'), pageSize: d.n('pageSize'), total: d.n('total'), onPage: (p) => setState(() => page = p)),
      ]);
    },
  );
}

/// The WhatsApp text of a quotation: the same words as on the website (frontend/src/lib/quotes.ts).
String quoteMessage(J quote, J s) {
  final cur = quote.s('currency'), t = quote.m('totals'), car = carOf(quote.m('vehicle')), delivery = quote.m('delivery'), pay = quote.m('payment');
  final lines = [
    for (final (i, it) in quote.l('items').indexed)
      () {
        final bits = joined([
          if (it.s('partNumber').isNotEmpty) 'Part no. ${it.s('partNumber')}',
          it.s('brand'),
          it.s('conditionType').isEmpty ? it.s('condition') : it.s('conditionType'),
          if (it.s('warranty').isNotEmpty && it.s('warranty') != 'No warranty') 'Warranty: ${it.s('warranty')}',
        ]);
        final gross = t.l('lines').elementAtOrNull(i)?.n('gross') ?? 0;
        return '${i + 1}. *${it.s('description').isEmpty ? 'Part' : it.s('description')}*${it.n('qty') > 1 ? ' x${it.n('qty')}' : ''}\n   $bits${bits.isEmpty ? '' : '\n   '}${quoteMoney(gross, cur)}';
      }(),
  ];
  final cost = delivery['cost'];
  return [
    'Hello${quote.m('customer').s('name').isEmpty ? '' : ' ${quote.m('customer').s('name')}'}, thank you for contacting ${s.s('brand')}.',
    '',
    '*Quotation ${quote.s('number')}*${car.isEmpty ? '' : ' for your $car'}:',
    '',
    ...lines,
    '',
    delivery.s('method') == 'pickup'
        ? 'Self pickup from our warehouse${s.s('mapLink').isEmpty ? '' : ': ${s.s('mapLink')}'}'
        : cost is! num
        ? 'Delivery: please share your location for the delivery charge'
        : 'Delivery: ${cost == 0 ? 'free' : quoteMoney(cost, cur)}',
    '*Total: ${quoteMoney(t.n('total'), cur)}*${quote.s('vatMode') == 'none' ? '' : ' (incl. ${quote['vatRate']}% VAT)'}',
    switch (pay.s('method')) {
      'link' => pay.s('link').isEmpty ? 'We will send you a payment link' : 'Pay online: ${pay.s('link')}',
      'cod' => 'Payment: cash on delivery',
      'pickup' => 'Payment: at pickup',
      _ => 'Payment: bank transfer (details on the quotation)',
    },
    '',
    'This price is valid for ${quote['validityDays']} working days. Please confirm your VIN (chassis number) so we can double-check the fit.',
    '${s.s('brand')} · ${s.s('phone')}',
  ].join('\n');
}

/// quotations always name the currency: "USD 120.00"
String quoteMoney(num n, String cur) => cur == 'USD' ? money(n).replaceFirst(r'$', 'USD ') : money(n, cur);

class QuotePage extends StatefulWidget {
  const QuotePage(this.id, {super.key});
  final String id;
  @override
  State<QuotePage> createState() => _QuotePageState();
}

class _QuotePageState extends State<QuotePage> {
  final live = GlobalKey<LiveState>();
  late final path = '/quotes/${widget.id}';

  void show(J r) => live.currentState?.put({...?live.currentState?.data, 'quote': r.m('quote')});

  Future<void> edit() async {
    await Navigator.push(context, MaterialPageRoute<void>(builder: (_) => WebPage('/quotes/${widget.id}', 'Edit quotation')));
    live.currentState?.reload();
  }

  Future<void> changeStatus(J x) async {
    final to = await pick(context, 'Status', {for (final s in ['draft', 'sent', 'accepted', 'cancelled']) s: quoteStatus[s]!.$1}, chosen: x.s('status'));
    if (to != null && to != x.s('status')) await attempt(() async => show(await api.patch(path, {'status': to})), ok: 'Status saved');
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Quotation'), actions: [TextButton(onPressed: edit, child: const Text('Edit'))]),
    body: SafeArea(
      child: Live(
        path,
        key: live,
        builder: (context, d, _) {
          final x = d.m('quote'), s = d.m('settings'), c = x.m('customer'), t = x.m('totals'), cur = x.s('currency');
          final items = x.l('items'), phone = c.s('phone').replaceAll(RegExp(r'\D'), ''), invoiced = x.s('invoiceNumber').isNotEmpty;
          return PageList([
            Row(
              children: [
                Expanded(child: Text(x.s('number'), style: T.h1)),
                QuoteTag(x.s('status')),
              ],
            ),
            Text(joined([if (invoiced) 'Invoice ${x.s('invoiceNumber')}', x.s('createdBy'), dateTime(x['createdAt'])]), style: T.small),
            const SizedBox(height: 14),
            if (items.isEmpty) Note('No parts on this quotation yet.', action: 'Add parts', onTap: edit),
            if (items.isNotEmpty) ...[
              Row(
                children: [
                  Expanded(
                    child: FilledButton.icon(
                      style: FilledButton.styleFrom(backgroundColor: C.green),
                      icon: const Icon(Icons.chat_outlined, size: 18),
                      label: const Text('WhatsApp'),
                      onPressed: phone.length < 8 ? null : () => openOutside('https://wa.me/$phone?text=${Uri.encodeComponent(quoteMessage(x, s))}'),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(child: Act('Copy text', () => copy(quoteMessage(x, s)), icon: Icons.copy)),
                ],
              ),
              const SizedBox(height: 10),
              Row(
                children: [
                  Expanded(child: Act('PDF / print', () async => openWeb(context, '/print/quotes/${widget.id}?doc=${invoiced ? 'invoice' : 'quote'}', x.s('number')), icon: Icons.print_outlined)),
                  const SizedBox(width: 10),
                  Expanded(child: Act('Status', () => changeStatus(x), icon: Icons.flag_outlined, enabled: !invoiced)),
                ],
              ),
              const SizedBox(height: 14),
            ],
            Panel(
              title: 'Customer',
              child: Column(
                children: [
                  Field('Name', c.s('name')),
                  Field('Phone', c.s('phone')),
                  Field('Car', joined([carOf(x.m('vehicle')), x.m('vehicle').s('vin')])),
                ],
              ),
            ),
            Panel(
              title: 'Parts',
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  for (final (i, it) in items.indexed) ...[
                    Line('${it.s('description').isEmpty ? 'Part' : it.s('description')}${it.n('qty') > 1 ? ' x${it.n('qty')}' : ''}', quoteMoney(t.l('lines').elementAtOrNull(i)?.n('gross') ?? 0, cur)),
                    Text(joined([it.s('partNumber'), it.s('brand'), it.s('conditionType').isEmpty ? it.s('condition') : it.s('conditionType'), it.s('warranty')]), style: T.small),
                    const SizedBox(height: 6),
                  ],
                  const Divider(),
                  const SizedBox(height: 6),
                  Line('Total', quoteMoney(t.n('total'), cur)),
                ],
              ),
            ),
            if (items.isNotEmpty)
              Row(
                children: [
                  if (!invoiced) ...[
                    Expanded(
                      child: Act('Make invoice', () async {
                        if (await confirm(context, 'Make a tax invoice?', text: '${x.s('number')} gets its own invoice number. This can\'t be undone.', yes: 'Make invoice')) {
                          await attempt(() async => show(await api.post('$path/invoice')), ok: 'Invoice made');
                        }
                      }),
                    ),
                    const SizedBox(width: 10),
                  ],
                  Expanded(
                    child: x.s('status') == 'paid'
                        ? Act('Not paid after all', () async {
                            if (await confirm(context, 'Mark as not paid?', yes: 'Not paid')) await attempt(() async => show(await api.post('$path/paid', {'how': ''})), ok: 'Saved');
                          })
                        : Act('Mark as paid', () async {
                            final how = await pick(context, invoiced ? 'How did they pay?' : 'How did they pay? (this also makes the invoice)', paidHow);
                            if (how != null) await attempt(() async => show(await api.post('$path/paid', {'how': how})), ok: 'Marked as paid');
                          }),
                  ),
                ],
              ),
          ]);
        },
      ),
    ),
  );
}
