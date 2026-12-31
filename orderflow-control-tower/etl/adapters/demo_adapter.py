from pathlib import Path
from .local_adapter import LocalDirectoryAdapter


class DemoDatasetAdapter(LocalDirectoryAdapter):
    """
    Adaptador de demostración que lee archivos Excel ficticios desde demo_data/excel/.
    Permite ejecutar y probar el pipeline ETL completo localmente sin servicios externos.
    """

    source_name = "DEMO"

    def __init__(self, project_root: str):
        demo_excel_dir = Path(project_root) / "demo_data" / "excel"
        super().__init__(str(demo_excel_dir))
