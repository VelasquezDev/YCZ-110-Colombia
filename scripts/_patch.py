"""Utilidad para parchear archivos conservando su estilo de fin de línea (LF/CRLF).
Uso: from _patch import patch; patch('archivo', [(viejo, nuevo), ...])  -- falla si 'viejo' no aparece exactamente una vez."""
import sys

def patch(path, replacements, count=1):
    raw = open(path, 'rb').read().decode('utf-8')
    crlf = '\r\n' in raw
    text = raw.replace('\r\n', '\n')
    for old, new in replacements:
        n = text.count(old)
        if n != count:
            sys.exit(f'{path}: se esperaba {count} coincidencia(s) y hay {n} para:\n{old[:200]}')
        text = text.replace(old, new)
    if crlf:
        text = text.replace('\n', '\r\n')
    open(path, 'wb').write(text.encode('utf-8'))
    print('parcheado', path)
