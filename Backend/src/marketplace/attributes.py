"""Product options (size, colour, ...) and size charts, kept free of Django so the rules are easy to test.

A product may have attributes ("Size": S, M, L). A buyer must pick one value of every attribute the product has; the
choice is stored on the order line. A size chart is a small table the seller types as text, one row per line, cells
separated by "|", first line = column headings:

    Size | Chest (cm) | Waist (cm)
    S | 88 | 74
    M | 96 | 82
"""
MAX_VALUES = 30      # options per attribute
MAX_TEXT = 40        # characters in one option / table cell / attribute name
MAX_COLUMNS = 12
MAX_ROWS = 40
MAX_ATTRIBUTES = 10


def parse_values(text):
    """'S, M, L, M' -> ['S', 'M', 'L'] (comma separated, trimmed, duplicates dropped, order kept)."""
    seen, out = set(), []
    for part in (text or "").replace("\n", ",").split(","):
        value = part.strip()
        if value and value.casefold() not in seen:
            seen.add(value.casefold())
            out.append(value)
    return out


def validate_values(text):
    values = parse_values(text)
    if not values:
        raise ValueError("Enter at least one option, separated by commas (for example: S, M, L, XL).")
    if len(values) > MAX_VALUES:
        raise ValueError(f"Use at most {MAX_VALUES} options.")
    if any(len(v) > MAX_TEXT for v in values):
        raise ValueError(f"Each option must be {MAX_TEXT} characters or fewer.")
    return values


def parse_size_table(text):
    """-> (columns, rows). Raises ValueError with a message the admin can show."""
    lines = [ln.strip() for ln in (text or "").splitlines() if ln.strip()]
    if len(lines) < 2:
        raise ValueError("Enter a heading line and at least one row.")
    table = [[cell.strip() for cell in ln.split("|")] for ln in lines]
    width = len(table[0])
    if not 2 <= width <= MAX_COLUMNS:
        raise ValueError(f"Use between 2 and {MAX_COLUMNS} columns, separated by |.")
    for number, row in enumerate(table, start=1):
        if len(row) != width:
            raise ValueError(f"Line {number} has {len(row)} columns but the heading line has {width}.")
        if any(len(cell) > MAX_TEXT for cell in row):
            raise ValueError(f"Line {number}: each cell must be {MAX_TEXT} characters or fewer.")
    if not all(table[0]):
        raise ValueError("Every column in the heading line needs a name.")
    if len(table) - 1 > MAX_ROWS:
        raise ValueError(f"Use at most {MAX_ROWS} rows.")
    return table[0], table[1:]


def normalize_selection(attributes, selection):
    """Check a buyer's choice against the product's attributes.

    attributes: [(name, [allowed values])]; selection: {name: value}. Returns {name: value} in attribute order, using the
    seller's own spelling. Raises ValueError (message safe to show) for a missing, unknown or invalid choice."""
    selection = {str(k).strip(): str(v).strip() for k, v in (selection or {}).items()}
    names = {name for name, _ in attributes}
    unknown = [k for k in selection if k not in names]
    if unknown:
        raise ValueError("This product does not have the option '%s'." % unknown[0])
    chosen = {}
    for name, allowed in attributes:
        value = selection.get(name, "")
        if not value:
            raise ValueError(f"Choose a {name.lower()}.")
        match = next((a for a in allowed if a.casefold() == value.casefold()), None)
        if match is None:
            raise ValueError(f"'{value}' is not an available {name.lower()}.")
        chosen[name] = match
    return chosen
