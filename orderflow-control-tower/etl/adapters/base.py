# ==============================================================================
# INTERFAZ DE ADAPTADORES DE FUENTES DE DATOS (ETL)
# Permite desacoplar el motor ETL de cualquier almacenamiento privado o nube.
# ==============================================================================

from abc import ABC, abstractmethod
from typing import List, Dict, Any, Optional


class DataSourceAdapter(ABC):
    """Interfaz base para conectores de fuentes de datos del motor ETL."""

    source_name: str = "base"

    @abstractmethod
    def list_files(self, pattern: Optional[str] = None) -> List[Dict[str, Any]]:
        """Lista los archivos disponibles en la fuente configurada."""
        raise NotImplementedError

    @abstractmethod
    def read_file_bytes(self, file_ref: str) -> Optional[bytes]:
        """Lee un archivo en memoria (bytes) para procesamiento ETL sin disco intermedio."""
        raise NotImplementedError
