from .base import DataSourceAdapter
from .local_adapter import LocalDirectoryAdapter
from .demo_adapter import DemoDatasetAdapter


def get_data_source_adapter(sync_source: str, project_root: str, local_path: str) -> DataSourceAdapter:
    """Factoría de adaptadores de ingesta según SYNC_SOURCE (DEMO | LOCAL)."""
    mode = (sync_source or "DEMO").strip().upper()
    if mode == "DEMO":
        return DemoDatasetAdapter(project_root)
    return LocalDirectoryAdapter(local_path)


__all__ = [
    "DataSourceAdapter",
    "LocalDirectoryAdapter",
    "DemoDatasetAdapter",
    "get_data_source_adapter",
]
