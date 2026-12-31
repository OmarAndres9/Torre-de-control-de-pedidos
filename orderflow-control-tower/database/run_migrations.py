import os
import socket
import psycopg2
from dotenv import load_dotenv

regions = [
    "eu-west-3", "eu-central-1", "eu-west-1", "eu-west-2", "eu-north-1",
    "us-east-1", "us-east-2", "us-west-1", "us-west-2",
    "sa-east-1", "ca-central-1", "ap-southeast-1", "ap-southeast-2", 
    "ap-northeast-1", "ap-northeast-2", "ap-south-1", "me-central-1", "af-south-1"
]

def discover_and_run_migrations():
    # Cargar variables de entorno
    base_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    load_dotenv(os.path.join(base_dir, ".env"))

    db_password = os.getenv("DB_PASSWORD")
    supabase_url = os.getenv("SUPABASE_URL")
    
    if not db_password:
        print("Error: DB_PASSWORD no encontrado en el archivo .env")
        return
        
    project_id = supabase_url.split("//")[1].split(".")[0]
    db_user = f"postgres.{project_id}"
    db_name = "postgres"

    print(f"Buscando la región correcta de Supabase para el proyecto '{project_id}'...")
    print(f"Usuario de conexión: {db_user}")

    active_conn = None
    working_host = None
    working_port = None

    # Probar puertos 5432 y 6543 en las regiones
    for port in [5432, 6543]:
        if active_conn:
            break
        print(f"\nProbando puerto {port}...")
        for region in regions:
            host = f"aws-0-{region}.pooler.supabase.com"
            try:
                # Probar conexión TCP rápida primero
                print(f"Probando {region}...", end=" ", flush=True)
                conn = psycopg2.connect(
                    host=host,
                    port=port,
                    database=db_name,
                    user=db_user,
                    password=db_password,
                    connect_timeout=3
                )
                # Si llega aquí, la conexión fue exitosa!
                print("¡CONECTADO!")
                active_conn = conn
                working_host = host
                working_port = port
                break
            except Exception as e:
                # Mostrar error abreviado
                err_str = str(e).strip().replace("\n", " ")
                print(f"Fallo")

    if not active_conn:
        print("\n[!] Error: No se pudo establecer conexión en ninguna región con las credenciales proporcionadas.")
        print("Por favor, verifica:")
        print("1. Que la contraseña en .env sea correcta.")
        print("2. Que no haya restricciones de firewall en tu red local.")
        return

    try:
        active_conn.autocommit = True
        cursor = active_conn.cursor()
        print(f"\nConexión exitosa a {working_host}:{working_port}")
        print("Iniciando ejecución de migraciones...")

        # 1. Leer y ejecutar schema.sql
        schema_path = os.path.join(base_dir, "database", "schema.sql")
        print(f"\nEjecutando {schema_path}...")
        with open(schema_path, "r", encoding="utf-8") as f:
            schema_sql = f.read()
        cursor.execute(schema_sql)
        print("Tablas e índices creados con éxito.")

        # 2. Leer y ejecutar views_rls.sql
        views_path = os.path.join(base_dir, "database", "views_rls.sql")
        print(f"\nEjecutando {views_path}...")
        with open(views_path, "r", encoding="utf-8") as f:
            views_sql = f.read()
        cursor.execute(views_sql)
        print("Vistas y políticas RLS configuradas con éxito.")

        cursor.close()
        active_conn.close()
        print("\n==============================================")
        print("¡MIGRACIONES EJECUTADAS CON ÉXITO!")
        print(f"Host de conexión utilizado: {working_host}:{working_port}")
        print("==============================================")

        # Actualizar el archivo .env con la URL de base de datos correcta para uso futuro del backend
        env_path = os.path.join(base_dir, ".env")
        with open(env_path, "r", encoding="utf-8") as f:
            env_lines = f.readlines()
            
        new_lines = []
        db_url_updated = False
        db_url_str = f"DATABASE_URL=postgresql://{db_user}:{db_password}@{working_host}:{working_port}/{db_name}\n"
        
        for line in env_lines:
            if line.startswith("DATABASE_URL="):
                new_lines.append(db_url_str)
                db_url_updated = True
            else:
                new_lines.append(line)
                
        if not db_url_updated:
            new_lines.append("\n# Conexión Directa a la Base de Datos\n")
            new_lines.append(db_url_str)
            
        with open(env_path, "w", encoding="utf-8") as f:
            f.writelines(new_lines)
            
        print("Archivo .env actualizado con la variable DATABASE_URL.")

    except Exception as e:
        print(f"\nError durante la ejecución del script SQL: {e}")

if __name__ == "__main__":
    discover_and_run_migrations()
