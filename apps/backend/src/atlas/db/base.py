"""SQLAlchemy 2 declarative base and PostgreSQL/SQLite compatible column types."""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import AsyncAttrs
from sqlalchemy.orm import DeclarativeBase

JSONBCompat = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")


class Base(AsyncAttrs, DeclarativeBase):
    """Base declarative class for all ATLAS SQLAlchemy models."""
