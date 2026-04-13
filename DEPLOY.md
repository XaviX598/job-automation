# Job Autopilot - Deployment Guide

## Arquitectura

```
┌─────────────────────────────────────────────────────────┐
│                    Vercel (Frontend)                    │
│                        UI/Next.js                        │
│                       :3000 (o deploy)                   │
└─────────────────────┬───────────────────────────────────┘
                      │
                      │ API calls
                      ▼
┌─────────────────────────────────────────────────────────┐
│              Oracle Cloud (Backend/API)                 │
│                 Express + Playwright                     │
│                     :3001                               │
└─────────────────────────────────────────────────────────┘
```

## Desarrollo Local

### 1. Backend (Oracle Cloud - local)

```bash
# Instalar dependencias del backend
cd backend
npm install

# Correr el servidor backend
npm start
# o
node server.js
```

El backend corre en `http://localhost:3001`

### 2. Frontend (Vercel - local)

```bash
# Instalar dependencias de la UI
cd ui
npm install

# Correr en desarrollo
npm run dev
```

La UI corre en `http://localhost:3000`

### 3. Desarrollo completo

En dos terminals separadas:

```bash
# Terminal 1: Backend
cd backend && npm start

# Terminal 2: Frontend
cd ui && npm run dev
```

---

## Deployment a Producción

### Backend → Oracle Cloud

1. **Crear VM en Oracle Cloud:**
   - Ir a Oracle Cloud → Compute → Instances
   - Crear nueva instancia (Always Free: VM.Standard.E2.1.Micro)
   - Asegurarse de tener Playwright instalado

2. **Subir el código:**
   ```bash
   # Desde tu máquina local
   scp -r job-autopilot user@oracle-ip:/home/user/
   ```

3. **Instalar y correr:**
   ```bash
   ssh user@oracle-ip
   cd job-autopilot
   npm install --prefix backend
   cd backend
   npm start &
   ```

4. **Configurar firewall:**
   ```bash
   sudo iptables -A INPUT -p tcp --dport 3001 -j ACCEPT
   ```

5. **Para que arranque solo:**
   -Crear systemd service o usar pm2:
   ```bash
   npm install -g pm2
   pm2 start server.js --name job-autopilot
   pm2 save
   pm2 startup
   ```

### Frontend → Vercel

1. **Subir a GitHub:**
   ```bash
   # En el root del proyecto
   git add ui/
   git commit -m "Add Next.js UI"
   git push
   ```

2. **Conectar a Vercel:**
   - Ir a vercel.com
   - Importar repo
   - Seleccionar folder: `ui`
   - Configurar:
     - Framework Preset: Next.js
     - Build Command: `next build`
     - Output Directory: `.next`

3. **Configurar variables de entorno en Vercel:**
   ```
   API_URL=http://tu-oracle-ip:3001
   ```

---

## Configuración de Secrets

### En el servidor (Oracle)

```bash
# Crear config/secrets.yaml con las credenciales:
linkedin_email: tu@email.com
linkedin_password: tu-password

# También podés usar variables de entorno:
export LINKEDIN_EMAIL=""
export LINKEDIN_PASSWORD=""
```

---

## Uso

1. **Primera vez - Login:**
   - Ir a la UI en Vercel
   - Ejecutar comando `login` con plataforma `linkedin`
   - Se abre el navegador para hacer login manualmente
   - Queda la sesión guardada para futuras postulaciones

2. **Buscar ofertas:**
   - Ejecutar `search` con la plataforma deseada

3. **Aplicar:**
   - Ejecutar `apply` con límite (ej: 10)

---

## Notas Importantes

- **Playwright** requiere un display server. En Oracle sin GUI, usar:
  ```bash
  xvfb-run node server.js
  ```
  O configurar Playwright con headless: true

- **Sesiones persistentes** se guardan en:
  `data/users/<user>/browser-profiles/<platform>/`

- **Data** (CSV, CVs) se mantiene en el servidor de Oracle.

- Tenés que hacer backup del folder `data/` periódicamente.