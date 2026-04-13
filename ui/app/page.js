'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export default function Home() {
  const router = useRouter();
  const [stats, setStats] = useState({ total: 0, success: 0, failed: 0, pending: 0, byPlatform: {} });
  const [recent, setRecent] = useState([]);
  const [portals, setPortals] = useState([]);
  const [run, setRun] = useState(null);
  const [loading, setLoading] = useState(false);
  const [platform, setPlatform] = useState('all');
  const [limit, setLimit] = useState(10);
  const [user, setUser] = useState(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);

  // Verificar autenticación al iniciar
  useEffect(() => {
    const token = localStorage.getItem('token');
    const storedUser = localStorage.getItem('user');
    
    if (!token || !storedUser) {
      router.push('/auth');
      return;
    }
    
    setUser(JSON.parse(storedUser));
    setIsAuthenticated(true);
  }, [router]);

  // Fetch data solo si está autenticado
  useEffect(() => {
    if (!isAuthenticated) return;
    
    fetchData();
    const interval = setInterval(() => {
      fetchRunStatus();
      fetchData();
    }, 2000);
    return () => clearInterval(interval);
  }, [isAuthenticated]);

  useEffect(() => {
    if (!isAuthenticated || run?.status !== 'running') return;
    const interval = setInterval(fetchRunStatus, 1000);
    return () => clearInterval(interval);
  }, [isAuthenticated, run?.status]);

  const logout = () => {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    router.push('/auth');
  };

  const fetchData = async () => {
    try {
      const [statsRes, portalsRes] = await Promise.all([
        fetch(`${API_URL}/api/stats`).then(r => r.json()).catch(() => ({ stats: {}, recent: [] })),
        fetch(`${API_URL}/api/portals`).then(r => r.json()).catch(() => ({ portals: [] }))
      ]);
      setStats(statsRes.stats || { total: 0, success: 0, failed: 0, pending: 0, byPlatform: {} });
      setRecent(statsRes.recent || []);
      setPortals(portalsRes.portals || []);
    } catch (e) {
      console.error('Error fetching data:', e);
    }
  };

  const fetchRunStatus = async () => {
    try {
      const res = await fetch(`${API_URL}/api/run`);
      const data = await res.json();
      setRun(data.run);
    } catch (e) {
      console.error('Error fetching run:', e);
    }
  };

  const startTask = async (command) => {
    setLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command, platform, limit })
      });
      const data = await res.json();
      setRun(data.run);
    } catch (e) {
      console.error('Error starting task:', e);
    }
  };

  const stopTask = async () => {
    try {
      await fetch(`${API_URL}/api/stop`, { method: 'POST' });
    } catch (e) {
      console.error('Error stopping task:', e);
    }
  };

  const clearHistory = async () => {
    if (!confirm('¿Seguro que quieres borrar el historial? Se guardará un backup.')) {
      return;
    }
    try {
      const res = await fetch(`${API_URL}/api/applications/clear`, { method: 'POST' });
      const data = await res.json();
      if (data.ok) {
        fetchData();
      }
    } catch (e) {
      console.error('Error clearing history:', e);
    }
  };

  const connectPortal = async (portal) => {
    // LinkedIn: login asistido automático
    if (portal.id === 'linkedin') {
      const confirmed = confirm(
        `¿Iniciar sesión en LinkedIn?\n\n` +
        `Se abrirá el navegador.`
      );
      if (confirmed) {
        startTask('login');
      }
      return;
    }

    // Para otras plataformas: verificar perfil guardado primero
    setLoading(true);
    try {
      const resCheck = await fetch(`${API_URL}/api/portals/check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform: portal.id })
      });
      const dataCheck = await resCheck.json();
      
      if (dataCheck.connected) {
        setPortals(portals.map(p =>
          p.id === portal.id ? { ...p, connected: true, status: 'connected' } : p
        ));
        setLoading(false);
        return;
      }
    } catch (e) {
      console.error('Error:', e);
    }

    // Si no tiene perfil: abrir navegador del sistema
    const abrir = confirm(
      `${portal.name}: Sin sesión guardada\n\n` +
      `Para aplicar a empleos, necesitás tener sesión iniciada.\n\n` +
      `¿Abrir el navegador para iniciar sesión?`
    );
    
    if (!abrir) {
      // Opción de marcar manualmente
      const manual = confirm(
        `¿Ya tienes sesión iniciada en ${portal.name}\n` +
        `en otro navegador/ventana?\n\n` +
        `Si es así, podés marcarlo como conectado.`
      );
      if (manual) {
        setPortals(portals.map(p =>
          p.id === portal.id ? { ...p, connected: true, status: 'connected' } : p
        ));
      }
      setLoading(false);
      return;
    }

    // Abrir navegador
    try {
      await fetch(`${API_URL}/api/portals/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform: portal.id })
      });
      
      // Esperar a que inicie sesión
      const terminado = confirm(
        `Navegador abierto.\n\n` +
        `1. Iniciá sesión en ${portal.name}\n` +
        `2. Después, volvé aquí\n` +
        `3. ACEPTAR`
      );
      
      if (terminado) {
        // Verificar
        const resFinal = await fetch(`${API_URL}/api/portals/check`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ platform: portal.id })
        });
        const dataFinal = await resFinal.json();
        
        if (dataFinal.connected) {
          setPortals(portals.map(p =>
            p.id === portal.id ? { ...p, connected: true, status: 'connected' } : p
          ));
        }
      }
    } catch (e) {
      console.error('Error:', e);
    }
    
    setLoading(false);
  };

  // Verificar si LinkedIn está conectado
  const linkedInConnected = portals.some(p => p.id === 'linkedin' && p.connected);

  // Obtener nombre del comando para mostrar
  const getCommandLabel = (cmd) => {
    switch (cmd) {
      case 'search': return 'buscando ofertas...';
      case 'apply': return 'enviando postulaciones...';
      case 'login': return 'iniciando sesión...';
      default: return cmd;
    }
  };

  return (
    <div className="container">
      <header className="header">
        <div>
          <h1>🤖 Job Autopilot</h1>
          {user && <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Hola, {user.name}</span>}
        </div>
        <button onClick={logout} className="btn" style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}>
          Cerrar Sesión
        </button>
      </header>

      {/* Portales */}
      <section className="card">
        <h2 style={{ marginBottom: '1rem' }}>📱 Cuentas</h2>
        <div className="platforms">
          {portals.map(portal => (
            <div key={portal.id} className="platform-card">
              <div className="platform-info">
                <h3>{portal.name}</h3>
                <p>{portal.description}</p>
              </div>
              {portal.connected ? (
                <span className="status-badge status-connected">Sesión iniciada</span>
              ) : (
                <button
                  className="btn"
                  onClick={() => connectPortal(portal)}
                  disabled={run?.status === 'running' || portal.id === 'linkedin'}
                  style={{ background: '#8b5cf6', color: 'white', fontSize: '0.75rem', padding: '0.4rem 0.75rem' }}
                >
                  {portal.id === 'linkedin' ? 'Iniciar sesión' : 'Verificar'}
                </button>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Estado de la tarea */}
      {run?.status === 'running' && (
        <div className="status-bar running">
          <div className="spinner"></div>
          <span>{getCommandLabel(run.command)}</span>
          <button className="btn" onClick={stopTask} style={{ marginLeft: 'auto', background: 'var(--error)', color: 'white' }}>
            Detener
          </button>
        </div>
      )}

      {run?.status === 'completed' && (
        <div className="status-bar completed">
          <span>✓ Tarea completada</span>
        </div>
      )}

      {run?.status === 'failed' && (
        <div className="status-bar failed">
          <span>✗ La tarea tuvo un problema</span>
        </div>
      )}

      {run?.status === 'stopping' && (
        <div className="status-bar">
          <span>Deteniendo...</span>
        </div>
      )}

      {/* Acciones */}
      <section className="card">
        <h2 style={{ marginBottom: '1rem' }}>⚡ Acciones</h2>
        
        <div className="form-group">
          <label>Dónde buscar:</label>
          <select value={platform} onChange={e => setPlatform(e.target.value)} disabled={run?.status === 'running'}>
            <option value="all">Todas las plataformas</option>
            <option value="linkedin">Solo LinkedIn</option>
            <option value="indeed">Solo Indeed</option>
            <option value="computrabajo">Solo Computrabajo</option>
            <option value="multitrabajo">Solo Multitrabajo</option>
          </select>
        </div>

        <div className="form-group">
          <label>Cuántas postular:</label>
          <input
            type="number"
            value={limit}
            onChange={e => setLimit(Number(e.target.value))}
            min={1}
            max={50}
            disabled={run?.status === 'running'}
          />
        </div>

        <div className="actions" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
          <button
            className="btn btn-primary"
            onClick={() => startTask('apply')}
            disabled={loading || run?.status === 'running'}
          >
            📩 Postular ({limit})
          </button>

          <button
            className="btn"
            onClick={stopTask}
            disabled={!run || run?.status !== 'running'}
            style={{ background: 'var(--error)', color: 'white' }}
          >
            ⏹ Detener
          </button>

          <button
            className="btn"
            onClick={clearHistory}
            disabled={loading || run?.status === 'running'}
            style={{ background: 'var(--warning)', color: 'white' }}
          >
            🗑 Borrar Historial
          </button>
        </div>

        {/* Logs */}
        {run?.logs?.length > 0 && (
          <div className="logs" style={{ marginTop: '1rem' }}>
            {run.logs.slice(-30).map((log, i) => (
              <div key={i} className={`log-entry ${log.stream === 'stderr' ? 'log-stderr' : 'log-stdout'}`}>
                {log.line}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Historial */}
      <section className="recent-jobs">
        <h2>📋 Últimas Postulaciones</h2>
        <div className="job-list">
          {recent.length === 0 ? (
            <div className="job-item">
              <p style={{ color: 'var(--text-muted)' }}>No hay postulaciones todavía</p>
            </div>
          ) : (
            recent.slice(0, 8).map((job, i) => (
              <div key={i} className="job-item">
                <div className="job-info">
                  <h4>{job.title}</h4>
                  <p>{job.company} • {job.platform}</p>
                </div>
                <span className={`job-status ${job.status === 'applied' || job.status === 'success' ? 'success' : ''}`}>
                  {job.status === 'applied' ? 'Enviada' : job.status === 'failed' ? 'Fallida' : job.status}
                </span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}