import 'package:material_ui/material_ui.dart';

import '../api.dart';
import '../ui.dart';
import '../util.dart';
import '../web.dart';
import 'dashboard.dart';

String qtyText(J x) => x['quantity'] != null
    ? '${x['quantity']}'
    : x['inStock'] == true
    ? 'In stock'
    : x['inStock'] == false
    ? '0'
    : '—';

class InventoryPage extends StatefulWidget {
  const InventoryPage({super.key});
  @override
  State<InventoryPage> createState() => _InventoryPageState();
}

class _InventoryPageState extends State<InventoryPage> {
  final part = TextEditingController(), car = TextEditingController();
  String path = '';

  @override
  void dispose() {
    part.dispose();
    car.dispose();
    super.dispose();
  }

  void search() {
    FocusScope.of(context).unfocus();
    final p = part.text.trim();
    if (p.isEmpty) return toast('Type a part number or a part name');
    setState(() => path = '/master/search?${q({'q': p, 'vehicle': car.text.trim()})}');
  }

  @override
  Widget build(BuildContext context) => Column(
    children: [
      Material(
        color: Colors.white,
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(
            children: [
              TextField(controller: part, textInputAction: TextInputAction.next, decoration: const InputDecoration(labelText: 'Part number or name')),
              const SizedBox(height: 10),
              Row(
                children: [
                  Expanded(child: TextField(controller: car, textInputAction: TextInputAction.search, onSubmitted: (_) => search(), decoration: const InputDecoration(labelText: 'Car or VIN (optional)'))),
                  const SizedBox(width: 10),
                  FilledButton(onPressed: search, child: const Text('Search')),
                ],
              ),
            ],
          ),
        ),
      ),
      const Divider(),
      Expanded(child: path.isEmpty ? start() : Live(path, key: ValueKey(path), every: 0, builder: (context, d, _) => results(d))),
    ],
  );

  Widget start() => Live(
    '/master/summary',
    every: 0,
    builder: (context, d, _) => PageList([
      const Padding(padding: EdgeInsets.fromLTRB(2, 2, 2, 12), child: Text('Searches all your eBay stores and every vendor list.', style: T.body)),
      Row(
        children: [
          Expanded(child: OutlinedButton(onPressed: () => openWeb(context, '/inventory/vehicle', 'Parts for a vehicle'), child: const Text('By vehicle'))),
          const SizedBox(width: 10),
          Expanded(child: OutlinedButton(onPressed: () => openWeb(context, '/inventory/bulk', 'Bulk lookup'), child: const Text('Bulk lookup'))),
        ],
      ),
      const SizedBox(height: 14),
      Panel(
        title: 'What is searched',
        child: Column(
          children: [
            for (final s in d.l('stores')) Line(s.s('name'), count(s.n('active'), 'active listing')),
            Line('Vendors', '${count(d.n('vendorItems'), 'part')} from ${count(d.n('vendors'), 'vendor')}'),
          ],
        ),
      ),
    ]),
  );

  Widget results(J d) {
    final a = d.m('availability'), v = d.m('vehicle'), listings = d.l('listings'), vendors = d.l('vendorItems');
    final fits = switch (v.s('fits')) {
      'yes' => ('Fits', C.green),
      'likely' => ('Likely fits', C.amber),
      'no' => ("Doesn't fit", C.red),
      _ => ("Can't tell if it fits", C.soft),
    };
    final names = d.m('compatibility').l('vehicles');
    return PageList([
      Tiles([
        Tile('On eBay', a.n('ebayQuantity'), hint: count(a.n('ebayListings'), 'listing'), color: a.n('ebayQuantity') > 0 ? C.green : null),
        Tile('At vendors', a.n('vendorQuantity'), hint: joined([count(a.n('vendors'), 'vendor'), if (a.n('vendorInStockNoCount') > 0) '${a.n('vendorInStockNoCount')} in stock, no count']), color: a.n('vendorQuantity') > 0 ? C.green : null),
      ]),
      if (v.isNotEmpty) Panel(title: fits.$1, child: Text(joined([v.s('text'), v.s('reason')], '\n'), style: T.body)),
      Panel(title: 'eBay listings (${listings.length})', flush: true, child: Rows([for (final x in listings) listing(x)], empty: 'No listing found.')),
      Panel(title: 'Vendor parts (${vendors.length})', flush: true, child: Rows([for (final x in vendors) vendor(x)], empty: 'No vendor has it.')),
      if (names.isNotEmpty) Panel(title: 'Fits these cars', child: Column(children: [for (final x in names.take(30)) Line(x.s('vehicle'), x.s('years'))])),
    ]);
  }

  Widget warn(J x) => Wrap(
    spacing: 6,
    children: [
      if (const {'related': 'Other number', 'possible': 'Possible', 'partial': 'Part of the number'}[x.s('match')] case final String how) Tag(joined([how, x.s('via')])),
      if (x['fits'] == true) const Tag('Fits', color: C.green),
      if (x['fits'] == false) const Tag("Doesn't fit", color: C.red),
      if (x.s('positionConflict').isNotEmpty) Tag(x.s('positionConflict'), color: C.red),
    ],
  );

  Widget listing(J x) => ListTile(
    onTap: () => openOutside(x.s('url')),
    onLongPress: () => copy(x.s('url')),
    leading: x.s('imageUrl').isEmpty
        ? null
        : ClipRRect(
            borderRadius: BorderRadius.circular(6),
            child: Image.network(x.s('imageUrl'), width: 46, height: 46, fit: BoxFit.cover, errorBuilder: (_, _, _) => const SizedBox(width: 46, height: 46)),
          ),
    title: Text(x.s('title'), style: T.body.copyWith(color: C.ink), maxLines: 2, overflow: TextOverflow.ellipsis),
    subtitle: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(joined([x.s('storeName'), x.s('condition'), x.s('position')]), style: T.small), warn(x)]),
    trailing: price(money(x.n('price'), x.s('currency')), 'Qty ${qtyText(x)}'),
  );

  Widget vendor(J x) => ListTile(
    title: Text(x.s('title').isEmpty ? x.s('partNumber') : x.s('title'), style: T.body.copyWith(color: C.ink), maxLines: 2, overflow: TextOverflow.ellipsis),
    subtitle: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(joined([joined([x.s('vendorName'), x.s('supplier')], ', '), x.s('partNumber'), x.s('brand'), x.s('condition'), if (x['leadTimeDays'] != null) '${x['leadTimeDays']} days', x.s('location')]), style: T.small),
        warn(x),
      ],
    ),
    trailing: price(x['price'] == null ? '—' : money(x.n('price')), joined(['Qty ${qtyText(x)}', if (x['cost'] != null) 'cost ${money(x.n('cost'))}'], '\n')),
    onLongPress: () => copy(x.s('partNumber')),
  );

  Widget price(String top, String below) => Column(
    mainAxisAlignment: MainAxisAlignment.center,
    crossAxisAlignment: CrossAxisAlignment.end,
    children: [Text(top, style: T.name), Text(below, style: T.small, textAlign: TextAlign.right)],
  );
}
