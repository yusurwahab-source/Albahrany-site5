"""Prices of an offer: totals, payments, and "change the price only". Standard library only.

    python3 quote.py totals offer.json
    python3 quote.py reprice offer.json '{"1": "810.00"}' new-offer.json

offer.json (amounts are strings or whole numbers; null = the price is not known):
    { "currency": "USD",
      "items":    [{ "no": "1", "model": "...", "description": "...", "unit": "pcs", "qty": "2", "unit_price": "100.00" }],
      "extras":   [{ "label": "Transport", "amount": "400" }],
      "payments": [{ "label": "Advance", "percent": "50" }],
      ... anything else (scope, terms, warranty) is carried along untouched }

Totals are always computed and never stored in the file, so an old total cannot survive a new price.
"""

import copy
import json
import sys
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

# smallest amount written in each currency; another currency has to be added here on purpose
STEP = {"USD": Decimal("0.01"), "EUR": Decimal("0.01"), "IQD": Decimal("1")}


def _number(value, what):
    if isinstance(value, (float, bool)):
        raise ValueError(f"{what}: write the number as text, not as a float")
    try:
        n = Decimal(str(value))
    except InvalidOperation:
        raise ValueError(f"{what}: not a number: {value!r}") from None
    if not n.is_finite() or n < 0:
        raise ValueError(f"{what}: must be zero or more")
    return n


def _step(offer):
    if offer.get("currency") not in STEP:
        raise ValueError(f"currency must be one of {', '.join(STEP)}")
    return STEP[offer["currency"]]


def totals(offer):
    """Line totals, total and payments as text. A missing price makes the total None, never zero."""
    step = _step(offer)
    money = lambda n: str(n.quantize(step, ROUND_HALF_UP))
    numbers = [str(i["no"]) for i in offer["items"]]
    if len(set(numbers)) != len(numbers):
        raise ValueError("two items have the same number")
    lines, missing, known = {}, [], Decimal(0)
    for item in offer["items"]:
        no = str(item["no"])
        qty = _number(item["qty"], f"item {no} quantity")
        if item.get("unit_price") is None:
            lines[no] = None
            missing.append(no)
            continue
        line = (qty * _number(item["unit_price"], f"item {no} price")).quantize(step, ROUND_HALF_UP)
        lines[no] = money(line)
        known += line
    for extra in offer.get("extras", []):
        if extra.get("amount") is None:
            missing.append(extra["label"])
        else:
            known += _number(extra["amount"], extra["label"]).quantize(step, ROUND_HALF_UP)
    out = {"currency": offer["currency"], "lines": lines, "missing": missing, "known_subtotal": money(known),
           "total": None if missing else money(known), "payments": []}
    payments = offer.get("payments", [])
    if payments:
        shares = [_number(p["percent"], p["label"]) for p in payments]
        if sum(shares) != 100:
            raise ValueError(f"the payments add up to {sum(shares)}%, not 100%")
        if not missing:
            amounts = [(known * s / 100).quantize(step, ROUND_HALF_UP) for s in shares]
            amounts[-1] = known - sum(amounts[:-1])  # the last one takes the rounding, so they add up
            out["payments"] = [{"label": p["label"], "percent": str(p["percent"]), "amount": money(a)} for p, a in zip(payments, amounts)]
    return out


def show(amount):
    """12900.00 as 12,900.00, for the document."""
    return "" if amount is None else f"{Decimal(amount):,}"


def reprice(offer, prices):
    """New unit prices by item number. Returns (new offer, what changed); nothing but the prices is touched."""
    new = copy.deepcopy(offer)
    by_no = {str(i["no"]): i for i in new["items"]}
    unknown = [n for n in prices if n not in by_no]
    if unknown:
        raise ValueError("no such item: " + ", ".join(unknown))
    before = totals(offer)
    for no, price in prices.items():
        by_no[no]["unit_price"] = str(_number(price, f"item {no} price"))
    after = totals(new)
    changes = []

    def note(what, old, now):
        if old != now:
            changes.append({"what": what, "old": old, "new": now})

    old_items = {str(i["no"]): i for i in offer["items"]}
    for no in prices:
        old = old_items[no].get("unit_price")
        note(f"item {no}: unit price", None if old is None else str(old), by_no[no]["unit_price"])
        note(f"item {no}: line total", before["lines"][no], after["lines"][no])
    note("total", before["total"], after["total"])
    for n, p in enumerate(after["payments"]):
        note(f"payment: {p['label']}", before["payments"][n]["amount"] if before["payments"] else None, p["amount"])
    return new, changes


def _main(args):
    load = lambda path: json.load(open(path, encoding="utf-8"))
    if len(args) == 2 and args[0] == "totals":
        print(json.dumps(totals(load(args[1])), ensure_ascii=False, indent=2))
    elif len(args) == 4 and args[0] == "reprice":
        new, changes = reprice(load(args[1]), json.loads(args[2]))
        with open(args[3], "w", encoding="utf-8") as f:
            json.dump(new, f, ensure_ascii=False, indent=2)
        print(json.dumps(changes, ensure_ascii=False, indent=2))
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    try:
        _main(sys.argv[1:])
    except (ValueError, KeyError) as e:
        sys.exit(f"ERROR: {e}")
