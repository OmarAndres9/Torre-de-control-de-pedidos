import fnmatch
import os
from pathlib import Path
from typing import List, Dict, Any, Optional
from .base import DataSourceAdapter


class LocalDirectoryAdapter(DataSourceAdapter):
    """Adaptador para leer archivos Excel/CSV desde una carpeta local configurable."""

    source_name = "LOCAL"

    def __init__(self, base_dir: str):
        self.base_dir = Path(base_dir)

    def list_files(self, pattern: Optional[str] = None) -> List[Dict[str, Any]]:
        if not self.base_dir.exists():
            return []
        patterns = [p.strip().upper() for p in (pattern or "*").split("|") if p.strip()]
        results: List[Dict[str, Any]] = []
        for entry in self.base_dir.rglob("*"):
            if not entry.is_file():
                continue
            if entry.name.startswith("~$"):
                continue
            if entry.suffix.lower() not in (".xlsx", ".xlsb", ".xls", ".csv"):
                continue
            upper_name = entry.name.upper()
            if any(fnmatch.fnmatch(upper_name, pat) for pat in patterns):
                stat = entry.stat()
                results.append({
                    "name": entry.name,
                    "ref": str(entry),
                    "mtime": stat.st_mtime,
                    "size": stat.st_size,
                })
        results.sort(key=lambda item: item["mtime"], reverse=True)
        return results

    def read_file_bytes(self, file_ref: str) -> Optional[bytes]:
        path = Path(file_ref)
        if not path.is_file():
            return None
        return path.read_bytes()
