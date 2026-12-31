import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import './index.css'

// Ocultar logs informativos en producción web (manteniendo siempre console.error/warn)
if (import.meta.env.PROD || (typeof window !== 'undefined' && !['localhost', '127.0.0.1'].includes(window.location.hostname))) {
  const noop = () => {};
  console.log = noop;
  console.info = noop;
  console.debug = noop;
}

class RootErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      errorMessage: error?.message || String(error || 'Error inesperado en la interfaz'),
    };
  }

  componentDidCatch(error, info) {
    console.error('[RootErrorBoundary] Error capturado en UI:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-6 text-slate-900 dark:text-slate-100">
          <div className="max-w-lg w-full rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-lg p-6 space-y-4">
            <div className="space-y-1">
              <h1 className="text-lg font-bold text-rose-700 dark:text-rose-400">
                Se produjo un error en la pantalla
              </h1>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                En lugar de quedarse en blanco, la aplicación capturó el fallo para que puedas recargar sin perder tus datos.
              </p>
            </div>
            <pre className="text-xs font-mono bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg p-3 overflow-auto max-h-40 whitespace-pre-wrap break-words text-rose-700 dark:text-rose-300">
              {this.state.errorMessage}
            </pre>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold cursor-pointer"
              >
                Recargar aplicación
              </button>
              <button
                type="button"
                onClick={() => this.setState({ hasError: false, errorMessage: '' })}
                className="px-4 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-sm font-medium cursor-pointer"
              >
                Reintentar sin recargar
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <RootErrorBoundary>
      <App />
    </RootErrorBoundary>
  </React.StrictMode>,
)
