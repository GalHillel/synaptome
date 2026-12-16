"""Product catalogue read API."""

from typing import Annotated

from fastapi import FastAPI, HTTPException, Query

SORTABLE = ("id", "name", "price_cents")


def _sort_value(product: dict, field: str):
    value = product[field]
    return value.casefold() if field == "name" else value


def create_app(products: list[dict]) -> FastAPI:
    """Each product is a dict: {"id": int, "name": str, "price_cents": int, "tags": list[str], "in_stock": bool}."""
    app = FastAPI(title="Catalogue")
    store = [dict(p) for p in products]

    @app.get("/products")
    def list_products(
        tag: Annotated[list[str] | None, Query()] = None,
        min_price: int | None = None,
        max_price: int | None = None,
        in_stock: bool | None = None,
        q: str | None = None,
        sort: str = "id",
        limit: Annotated[int, Query(ge=1, le=100)] = 20,
        offset: Annotated[int, Query(ge=0)] = 0,
    ):
        if min_price is not None and max_price is not None and min_price > max_price:
            raise HTTPException(status_code=422, detail="min_price must not be greater than max_price")

        keys: list[tuple[str, bool]] = []
        for raw in sort.split(","):
            raw = raw.strip()
            descending = raw.startswith("-")
            field = raw[1:] if descending else raw
            if field not in SORTABLE:
                raise HTTPException(status_code=400, detail=f"unknown sort field: {field}")
            keys.append((field, descending))

        wanted = {t.casefold() for t in tag or []}
        needle = (q or "").strip().casefold()

        def matches(p: dict) -> bool:
            if wanted and not wanted <= {t.casefold() for t in p["tags"]}:
                return False
            if min_price is not None and p["price_cents"] < min_price:
                return False
            if max_price is not None and p["price_cents"] > max_price:
                return False
            if in_stock is not None and p["in_stock"] != in_stock:
                return False
            if needle and needle not in p["name"].casefold():
                return False
            return True

        items = [p for p in store if matches(p)]
        # Python's sort is stable (also with reverse=True): sort by the final tie-breaker
        # first, then by each key from least to most significant.
        items.sort(key=lambda p: p["id"])
        for field, descending in reversed(keys):
            items.sort(key=lambda p, f=field: _sort_value(p, f), reverse=descending)

        return {"total": len(items), "items": items[offset : offset + limit]}

    return app
