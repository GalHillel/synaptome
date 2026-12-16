"""Invoice totals.

compute_invoice(lines, tax_rate, discount_code=None, used_codes=None) -> dict

`lines` is a list of {"sku": str, "unit_price": str, "qty": int}; `tax_rate` is a decimal
string such as "0.0825".

Intended rules:
 1. All money is computed with exact decimal arithmetic (never binary floats), and every
    rounding is to whole cents with ROUND_HALF_UP.
 2. Each line amount is unit_price * qty, rounded to cents per line. unit_price is a decimal
    string with up to 4 decimal places; qty must be a positive int (bool is not accepted),
    otherwise ValueError.
 3. subtotal is the sum of the line amounts.
 4. discount_code is matched case-insensitively and ignoring surrounding whitespace; an unknown
    code raises ValueError. The discount is the code's percentage of the subtotal, rounded to
    cents. Discounts apply before tax.
 5. Single-use codes raise ValueError if they appear in `used_codes`, the optional collection
    of codes this customer has already used (in canonical upper case). The function never
    modifies `used_codes` and keeps no state between calls.
 6. tax = (subtotal - discount) * tax_rate, rounded to cents.
 7. total = subtotal - discount + tax.
 8. Returns {"subtotal", "discount", "tax", "total"} as strings with exactly two decimals,
    e.g. "0.00", "1234.50".
"""

from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

DISCOUNTS = {"WELCOME10": 10, "VIP25": 25}  # percent off
SINGLE_USE = {"WELCOME10"}

_CENT = Decimal("0.01")


def _cents(value: Decimal) -> Decimal:
    return value.quantize(_CENT, rounding=ROUND_HALF_UP)


def _decimal(value, what: str) -> Decimal:
    if isinstance(value, bool) or not isinstance(value, (str, int, Decimal)):
        raise ValueError(f"{what} must be a decimal string")
    try:
        d = Decimal(str(value).strip())
    except InvalidOperation:
        raise ValueError(f"invalid {what}: {value!r}") from None
    if not d.is_finite():
        raise ValueError(f"invalid {what}: {value!r}")
    return d


def compute_invoice(lines, tax_rate, discount_code=None, used_codes=None):
    subtotal = Decimal("0")
    for line in lines:
        qty = line["qty"]
        if isinstance(qty, bool) or not isinstance(qty, int) or qty <= 0:
            raise ValueError("qty must be a positive integer")
        unit_price = _decimal(line["unit_price"], "unit_price")
        subtotal += _cents(unit_price * qty)

    discount = Decimal("0")
    if discount_code is not None:
        code = str(discount_code).strip().upper()
        if code not in DISCOUNTS:
            raise ValueError(f"unknown discount code: {discount_code!r}")
        if code in SINGLE_USE and used_codes is not None and code in used_codes:
            raise ValueError("discount code already used")
        discount = _cents(subtotal * Decimal(DISCOUNTS[code]) / Decimal(100))

    rate = _decimal(tax_rate, "tax_rate")
    tax = _cents((subtotal - discount) * rate)
    total = subtotal - discount + tax
    return {
        "subtotal": f"{subtotal:.2f}",
        "discount": f"{discount:.2f}",
        "tax": f"{tax:.2f}",
        "total": f"{total:.2f}",
    }
