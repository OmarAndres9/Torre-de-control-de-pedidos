from abc import ABC, abstractmethod
import polars as pl

class IngestaStrategy(ABC):
    @abstractmethod
    def extraer_datos(self, filepath: str) -> pl.DataFrame:
        """
        Lee un archivo Excel y devuelve un DataFrame de Polars normalizado.
        
        Args:
            filepath (str): Ruta al archivo Excel/XLSB a procesar.
            
        Returns:
            pl.DataFrame: DataFrame con columnas estandarizadas.
        """
        pass
