"""SQLAlchemy 2 declarative base and PostgreSQL/SQLite compatible column types."""

from collections.abc import Iterable
from typing import Any

import sqlalchemy as sa
from pgvector.sqlalchemy import Vector as PgVector
from sqlalchemy.dialects import postgresql
from sqlalchemy.engine import Dialect
from sqlalchemy.ext.asyncio import AsyncAttrs
from sqlalchemy.orm import DeclarativeBase
from sqlalchemy.types import TypeDecorator

DEFAULT_EMBEDDING_DIMENSIONS = 768

JSONBCompat = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")


class VectorCompat(TypeDecorator[list[float]]):
    """Stores fixed-dimension dense vectors in pgvector on PostgreSQL and JSON on SQLite."""

    impl = sa.JSON
    cache_ok = True

    def __init__(self, dimensions: int = DEFAULT_EMBEDDING_DIMENSIONS) -> None:
        super().__init__()
        if dimensions < 1:
            raise ValueError("VectorCompat dimensions must be positive.")
        self.dimensions = dimensions

    def load_dialect_impl(self, dialect: Dialect) -> sa.types.TypeEngine[Any]:
        if dialect.name == "postgresql":
            return dialect.type_descriptor(PgVector(self.dimensions))
        return dialect.type_descriptor(sa.JSON())

    def process_bind_param(
        self, value: list[float] | None, dialect: Dialect
    ) -> list[float] | None:
        if value is None:
            return None
        vec = [float(x) for x in value]
        if len(vec) != self.dimensions:
            raise ValueError(
                f"Expected embedding vector of length {self.dimensions}, got {len(vec)}."
            )
        return vec

    def process_result_value(
        self, value: Iterable[float] | None, dialect: Dialect
    ) -> list[float] | None:
        if value is None:
            return None
        return [float(x) for x in value]


class Base(AsyncAttrs, DeclarativeBase):
    """Base declarative class for all ATLAS SQLAlchemy models."""
