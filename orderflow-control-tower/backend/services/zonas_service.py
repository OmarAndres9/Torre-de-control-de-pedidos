# ==============================================================================
# RESOLUCIÓN Y DETECCIÓN AUTOMÁTICA DE ZONAS LOGÍSTICAS
# OrderFlow Control Tower - CLIENTE_A & CLIENTE_B
# ==============================================================================

import re
import unicodedata
from typing import Optional, Dict, Any, List

ZONAS_VALIDAS = ["Centro", "Levante", "Sur", "Norte", "Cataluña", "Intercompany"]

DICCIONARIO_ZONAS = [
    {
        "zona": "Levante",
        "codigosPostales": ["03", "12", "46", "30", "02"],
        "palabrasClave": [
            "ALICANTE", "ALACANT", "SAN ISIDRO", "ALBATERA", "SAN ISIDRO DE ALBATERA", 
            "ELCHE", "ELX", "ORIHUELA", "TORREVIEJA", "BENIDORM", "ALCOY", "ALCOI", 
            "ELDA", "PETRER", "VILLENA", "CREVILLENTE", "GUARDAMAR", "COX", "CALLOSA",
            "VALLONGA", "MONFORTE DEL CID", "NOVELDA", "ALTEA", "CALPE", "DENIA", "JAVEA",
            "VALENCIA", "VALÈNCIA", "PICASSENT", "RIBA-ROJA", "RIBARROJA", "PATERNA", 
            "SILLA", "CHESTE", "CHIVA", "TORRENT", "QUART DE POBLET", "SAGUNTO", "SAGUNT",
            "GANDIA", "ALZIRA", "XATIVA", "XIRIVELLA", "ALAQUAS", "MASSALFASSAR", 
            "ALMUSSAFES", "ALGEMESI", "PARC SAGUNT", "EL OLIVERAL", "MUSEROS", "ALBUIXECH",
            "CASTELLON", "CASTELLÓ", "VILA-REAL", "VILLARREAL", "ALMASSORA", "BORRIANA",
            "BURRIANA", "ONDA", "BENICASSIM", "VINAROS", "TORREBLANCA",
            "MURCIA", "CARTAGENA", "LORCA", "MOLINA DE SEGURA", "ALCANTARILLA",
            "LAS TORRES DE COTILLAS", "SANGONERA", "EL PALMAR", "CIEZA", "YECLA", "TOTANA",
            "ALBACETE", "ALMANSA", "HELLIN", "LA RODA", "VILLARROBLEDO", "CAMPOLLANO"
        ]
    },
    {
        "zona": "Sur",
        "codigosPostales": ["04", "11", "14", "18", "21", "23", "29", "41", "06", "10"],
        "palabrasClave": [
            "SEVILLA", "DOS HERMANAS", "ALCALA DE GUADAIRA", "LA RINCONADA", "CARMONA",
            "UTRERA", "ECIJA", "MAIRENA", "OSUNA", "CAMAS", 
            "MALAGA", "MÁLAGA", "ANTEQUERA", "MARBELLA", "FUENGIROLA", "MIJAS",
            "VELEZ-MALAGA", "TORREMOLINOS", "ESTEPONA", "RONDA",
            "CORDOBA", "CÓRDOBA", "LUCENA", "PUENTE GENIL", "MONTILLA", "CABRA",
            "CADIZ", "CÁDIZ", "JEREZ", "ALGECIRAS", "SAN FERNANDO", "PUERTO DE SANTA MARIA",
            "CHICLANA", "PUERTO REAL", "LOS BARRIOS", "SAN ROQUE",
            "GRANADA", "GUADIX", "MOTRIL", "BAZA", "LOJA",
            "HUELVA", "PALOS DE LA FRONTERA", "LEPE", "ALMONTE",
            "JAEN", "JAÉN", "LINARES", "UBEDA", "BAEZA", "ANDUJAR", "BAILEN", "GUARROMAN",
            "ALMERIA", "ALMERÍA", "ROQUETAS", "EL EJIDO", "NIJAR", "VICAR", "ADRA",
            "BADAJOZ", "MERIDA", "MÉRIDA", "DON BENITO", "ALMENDRALEJO", "ZAFRA",
            "CACERES", "CÁCERES", "PLASENCIA", "NAVALMORAL"
        ]
    },
    {
        "zona": "Cataluña",
        "codigosPostales": ["08", "17", "25", "43"],
        "palabrasClave": [
            "BARCELONA", "HOSPITALET", "BADALONA", "TERRASSA", "SABADELL", "MATARO",
            "MATARÓ", "SANTA COLOMA", "SANT CUGAT", "CORNELLA", "SANT BOI", "RUBI",
            "MANRESA", "VILANOVA", "VILADECANS", "CASTELLDEFELS", "GRANOLLERS",
            "CERDANYOLA", "MOLLET", "MARTORELLES", "PARETS", "ZONA FRANCA",
            "PRAT DE LLOBREGAT", "EL PRAT", "SANT ANDREU DE LA BARCA", "ABRERA",
            "MARTORELL", "VIC", "IGUALADA", "BARBERA DEL VALLES",
            "GIRONA", "GERONA", "FIGUERES", "BLANES", "LLORET", "OLOT", "SALT",
            "TARRAGONA", "REUS", "TORTOSA", "CAMBRILS", "SALOU", "VALLS", "CONSTANTI",
            "LLEIDA", "LÉRIDA", "TARREGA", "BALAGUER", "MOLLERUSSA"
        ]
    },
    {
        "zona": "Norte",
        "codigosPostales": ["01", "09", "15", "20", "22", "24", "26", "27", "31", "32", "33", "34", "36", "39", "42", "44", "48", "49", "50"],
        "palabrasClave": [
            "BILBAO", "VIZCAYA", "BIZKAIA", "GALDAKAO", "BARAKALDO", "GETXO", "BASAURI",
            "VITORIA", "VITORIA-GASTEIZ", "ARABA", "ALAVA", "ÁLAVA", 
            "DONOSTIA", "SAN SEBASTIAN", "GUIPUZCOA", "GIPUZKOA", "IRUN", "EIBAR",
            "SANTANDER", "TORRELAVEGA", "CANTABRIA",
            "OVIEDO", "GIJON", "GIJÓN", "AVILES", "ASTURIAS",
            "NAVARRA", "PAMPLONA", "TUDELA", "LOGROÑO", "LA RIOJA", "CALAHORRA",
            "ZARAGOZA", "PLAZA", "CALATAYUD", "HUESCA", "TERUEL",
            "CORUÑA", "A CORUÑA", "SANTIAGO DE COMPOSTELA", "FERROL", "VIGO", "PONTEVEDRA",
            "LUGO", "OURENSE",
            "BURGOS", "MIRANDA DE EBRO", "LEON", "LEÓN", "PONFERRADA", "PALENCIA", "ZAMORA"
        ]
    },
    {
        "zona": "Centro",
        "codigosPostales": ["28", "45", "19", "16", "13", "05", "40", "47", "37"],
        "palabrasClave": [
            "MADRID", "GETAFE", "LEGANES", "LEGANÉS", "FUENLABRADA", "ALCORCON", "ALCORCÓN",
            "MOSTOLES", "MÓSTOLES", "ALCALA DE HENARES", "TORREJON", "TORREJÓN",
            "ALCOBENDAS", "COSLADA", "SAN FERNANDO DE HENARES", "RIVAS", "VALDEMORO",
            "PINTO", "PARLA", "DAGANZO", "CIEMPOZUELOS", "VILLAVERDE", "VALLECAS",
            "TOLEDO", "TALAVERA", "ILLESCAS", "ONTIGOLA", "ONTÍGOLA", "SESEÑA", "SESENA",
            "NUMANCIA DE LA SAGRA", "TORRIJOS", "BOROX",
            "GUADALAJARA", "AZUQUECA", "CABANILLAS", "ALOVERA", "MARCHAMALO", "TORIJA",
            "CUENCA", "TARANCON", "CIUDAD REAL", "PUERTOLLANO", "TOMELLOSO",
            "ALCAZAR DE SAN JUAN", "VALDEPEÑAS", "MANZANARES",
            "AVILA", "ÁVILA", "SEGOVIA", "VALLADOLID", "MEDINA DEL CAMPO", "SALAMANCA"
        ]
    }
]

def _normalizar_texto(texto: Optional[str]) -> str:
    if not texto:
        return ""
    # Quitar tildes
    nfkd = unicodedata.normalize('NFKD', str(texto))
    sin_tildes = "".join([c for c in nfkd if not unicodedata.combining(c)])
    limpio = re.sub(r'[^A-Z0-9\s]', ' ', sin_tildes.upper())
    return " ".join(limpio.split())

def detectar_zona_por_texto(texto_libre: Optional[str]) -> Optional[str]:
    if not texto_libre:
        return None
    texto_norm = _normalizar_texto(texto_libre)
    if not texto_norm:
        return None

    # 1. Detección por Código Postal (2 primeros dígitos)
    cp_match = re.search(r'\b(0[1-9]|[1-4][0-9]|5[0-2])\d{3}\b', texto_norm)
    if cp_match:
        cp_prefix = cp_match.group(1)
        for item in DICCIONARIO_ZONAS:
            if cp_prefix in item["codigosPostales"]:
                return item["zona"]

    # 2. Palabras clave con límite de palabra estricto (evita falsos positivos como VIC en SERVICIO u ONDA en RONDA)
    for item in DICCIONARIO_ZONAS:
        for keyword in item["palabrasClave"]:
            kw_norm = _normalizar_texto(keyword)
            if not kw_norm:
                continue
            pattern = rf'\b{re.escape(kw_norm)}\b'
            if re.search(pattern, texto_norm):
                return item["zona"]

    return None

def resolver_zona_pedido(pedido_dict: Dict[str, Any]) -> str:
    """
    Determina la zona operativa de un pedido.
    Prioridad:
    1. Zona explícita si está presente y no es nula/genérica.
    2. Inferencia por destino (lugar_destino, nombre_destino, etc.).
    3. Inferencia por origen (lugar_origen, cargador).
    4. Fallback final unificado: 'Centro'.
    """
    if not pedido_dict:
        return "Centro"

    raw_zona = str(pedido_dict.get("zona") or "").strip()
    if raw_zona and raw_zona.lower() not in ["sin zona", "sin asignar", "null", "none", "-", "", "undefined"]:
        for zv in ZONAS_VALIDAS:
            if zv.lower() == raw_zona.lower() or zv.lower() in raw_zona.lower():
                return zv
        return raw_zona.capitalize()

    # 2. Si proviene de un archivo de zona de SharePoint (archivo_origen)
    archivo = str(pedido_dict.get("archivo_origen") or "").upper()
    if "INTERCOMPANY" in archivo:
        return "Intercompany"
    if "SUR" in archivo:
        return "Sur"
    if "NORTE" in archivo:
        return "Norte"
    if "CENTRO" in archivo:
        return "Centro"
    if "OESTE" in archivo:
        return "Centro"
    if "LEVANTE" in archivo:
        return "Levante"
    if "CATALU" in archivo:
        return "Cataluña"

    # 3. Fallback: Si solo proviene de TMS, inferir por destino
    textos_destino = [
        str(pedido_dict.get("lugar_destino") or ""),
        str(pedido_dict.get("nombre_destino") or ""),
        str(pedido_dict.get("destino") or ""),
        str(pedido_dict.get("referencia") or ""),
        str(pedido_dict.get("observaciones") or "")
    ]
    zona_destino = detectar_zona_por_texto(" ".join(textos_destino))
    if zona_destino:
        return zona_destino

    # Buscar en origen
    textos_origen = [
        str(pedido_dict.get("lugar_origen") or ""),
        str(pedido_dict.get("cargador") or ""),
        str(pedido_dict.get("origen") or "")
    ]
    zona_origen = detectar_zona_por_texto(" ".join(textos_origen))
    if zona_origen:
        return zona_origen

    return "Centro"
