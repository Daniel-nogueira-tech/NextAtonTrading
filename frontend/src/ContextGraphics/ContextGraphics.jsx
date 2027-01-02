import React from 'react';
import axios from 'axios';
import { createMarketEngine } from '../engine/MarketEngine.js';
// LEAK-FIX-R4: observe engine resets so context-held operation state is released.
import { MarketEngineProvider, useEngineResetCounter } from '../engine/useEngine.js';
import { useNavigate, useLocation } from 'react-router-dom';
import { useRef } from 'react';
import {
    deleteIndexedDBItem,
    getIndexedDBItem,
    setIndexedDBItem,
} from '../../IndexedDB/IndexedDB.js';

export const ContextGraphics = React.createContext(null);

// LEAK-FIX-R4: subscribe to reset changes below MarketEngineProvider, where engine context exists.
const EngineResetStateCleanup = ({ onReset }) => {
    const resetCounter = useEngineResetCounter();

    React.useEffect(() => {
        if (resetCounter === 0) return;
        onReset();
    }, [resetCounter, onReset]);

    return null;
};

const readStoredJson = (key, fallback) => {
    try {
        const saved = localStorage.getItem(key);
        return saved ? JSON.parse(saved) : fallback;
    } catch (error) {
        console.error(`Erro ao restaurar ${key}:`, error);
        return fallback;
    }
};

const hasStoredData = (value) => {
    if (Array.isArray(value)) return value.length > 0;
    return value != null && typeof value === 'object' && Object.keys(value).length > 0;
};

const getOperationStorageKeys = (mode) => {
    const prefix = mode === 'simulation' ? 'simulation' : 'real';
    return {
        signals: `${prefix}:signalsBySymbolState`,
        operations: `${prefix}:resultOperations`,
    };
};

const normalizeSchrodingerFeed = (payload, fallbackSymbol) => {
    const collection = payload?.data ?? payload;

    if (Array.isArray(collection)) {
        return collection
            .filter(item => item && typeof item === 'object' && Array.isArray(item.power_surges))
            .map(item => ({
                ...item,
                symbol: item.symbol || fallbackSymbol,
            }));
    }

    if (!collection || typeof collection !== 'object') return [];

    if (Array.isArray(collection.power_surges)) {
        return [{
            ...collection,
            symbol: collection.symbol || fallbackSymbol,
        }];
    }

    return Object.entries(collection).flatMap(([symbol, item]) => {
        if (!item || typeof item !== 'object' || !Array.isArray(item.power_surges)) return [];
        return [{ ...item, symbol }];
    });
};

const normalizePriceIndexFeed = (payload, fallbackSymbol) => {
    const collection = payload?.data ?? payload;

    if (Array.isArray(collection)) {
        if (collection.every(item => (
            item
            && typeof item === 'object'
            && item.symbol
            && Array.isArray(item.result ?? item.candles ?? item.data ?? item.prices)
        ))) {
            return collection;
        }
        return fallbackSymbol ? [{ symbol: fallbackSymbol, result: collection }] : [];
    }

    if (!collection || typeof collection !== 'object') return [];
    if (collection.symbol && Array.isArray(collection.result ?? collection.candles ?? collection.data)) {
        return [collection];
    }

    return Object.entries(collection).flatMap(([symbol, result]) => (
        Array.isArray(result) ? [{ symbol, result }] : []
    ));
};

// Helper para calcular o delay até o próximo limite de 5 minutos
const getNextFiveMinuteBoundaryDelay = () => {
    const now = new Date();
    const nextBoundary = new Date(now);

    nextBoundary.setSeconds(0, 0);
    nextBoundary.setMinutes(Math.floor(now.getMinutes() / 5) * 5 + 5);

    return Math.max(1000, nextBoundary.getTime() - now.getTime());
}

export const ContextGraphicsProvider = ({ children }) => {
    const urlBackend = import.meta.env.VITE_BACKEND_URL;
    const urlBackendSite = import.meta.env.VITE_BACKEND_URL_SITE;
    const navigate = useNavigate();
    const pathname = useLocation().pathname;

    const [tabs, setTabs] = React.useState([]);
    const [activeSymbol, setActiveSymbol] = React.useState(() => { return localStorage.getItem('symbol') || 'BTCUSDT' });
    const [mode, setMode] = React.useState(() => { return localStorage.getItem('mode') || 'real' });
    const [download, setDownload] = React.useState(false);
    const [loading, setLoading] = React.useState(() => readStoredJson("loading", true));
    const [movementTables, setMovementTables] = React.useState(false);
    const [dates, setDates] = React.useState(() => {
        const saved = localStorage.getItem("dates");
        return saved ? JSON.parse(saved).map(d => new Date(d)) : null;
    });


    // Indicadores para operações
    const vpprDataRef = useRef([]);
    const retestPointsStateRef = useRef([]);
    const pontsPartialRef = useRef([]);
    const retestPointsStatePrimaryRef = useRef([]);
    const amrsiDataRef = useRef([]);
    const schrodingerDataRef = useRef([]);

    // Dados do usuário
    const [userData, setUserData] = React.useState(null);
    const [isAuthenticated, setIsAuthenticated] = React.useState(false);

    // PopUpConfirm
    const [showPopUp, setShowPopUp] = React.useState(false)
    const [actionType, setActionType] = React.useState('')

    // Botão de operação
    const [buttonOperation, setButtonOperation] = React.useState({
        buy: false,
        sell: false,
        exit: false,
    });
    const [balanceAndRisk, setBalanceAndRisk] = React.useState({
        balance: 100,
        risk: 1
    });
    const [orderStop, setOrderStop] = React.useState('');
    const [orderTakeProfit, setOrderTakeProfit] = React.useState('');


    // Retorna os sinais de entrada
    const [signalsBySymbolState, setSignalsBySymbolStateRaw] = React.useState({});
    const [resultOperations, setResultOperationsRaw] = React.useState(null);
    const [operationDataHydrated, setOperationDataHydrated] = React.useState(false);
    const signalsBySymbolStateRef = useRef({});
    const resultOperationsRef = useRef(null);

    const setSignalsBySymbolState = React.useCallback((next) => {
        const resolved = typeof next === 'function'
            ? next(signalsBySymbolStateRef.current)
            : next;
        signalsBySymbolStateRef.current = resolved ?? {};
        setSignalsBySymbolStateRaw(resolved ?? {});
    }, []);

    const setResultOperations = React.useCallback((next) => {
        const resolved = typeof next === 'function'
            ? next(resultOperationsRef.current)
            : next;
        resultOperationsRef.current = resolved ?? null;
        setResultOperationsRaw(resolved ?? null);
    }, []);

    // Restaura os dados persistidos antes de permitir novas gravacoes.
    React.useEffect(() => {
        let cancelled = false;
        setOperationDataHydrated(false);

        const operationKeys = getOperationStorageKeys(mode);

        Promise.all([
            getIndexedDBItem(operationKeys.signals),
            getIndexedDBItem(operationKeys.operations),
        ]).then(([storedSignals, storedOperations]) => {
            if (cancelled) return;

            const legacySignals = storedSignals === undefined
                ? readStoredJson("signalsBySymbolState", {})
                : storedSignals;
            const legacyOperations = storedOperations === undefined
                ? readStoredJson("resultOperations", null)
                : storedOperations;

            if (storedSignals === undefined && hasStoredData(legacySignals)) {
                setIndexedDBItem(operationKeys.signals, legacySignals)
                    .then(() => localStorage.removeItem("signalsBySymbolState"))
                    .catch((error) => {
                        console.error('Erro ao migrar sinais para o IndexedDB:', error);
                    });
            }
            if (storedOperations === undefined && hasStoredData(legacyOperations)) {
                setIndexedDBItem(operationKeys.operations, legacyOperations)
                    .then(() => localStorage.removeItem("resultOperations"))
                    .catch((error) => {
                        console.error('Erro ao migrar operacoes para o IndexedDB:', error);
                    });
            }

            setSignalsBySymbolState(legacySignals);
            setResultOperations(legacyOperations);
            setOperationDataHydrated(true);
        }).catch((error) => {
            if (cancelled) return;
            console.error('Erro ao restaurar dados das operacoes no IndexedDB:', error);
            signalsBySymbolStateRef.current = {};
            resultOperationsRef.current = null;
            setSignalsBySymbolStateRaw({});
            setResultOperationsRaw(null);
            setOperationDataHydrated(true);
        });

        return () => {
            cancelled = true;
        };
    }, [mode]);

    const [signal, setSignal] = React.useState(() => (
        readStoredJson('signal', {})
    ));

    // LEAK-FIX-R4: clear context-held graphics and operation state when the engine resets.
    const clearStateOnEngineReset = React.useCallback(() => {
        if (mode !== 'simulation') return;
        signalsBySymbolStateRef.current = {};
        resultOperationsRef.current = null;
        setSignalsBySymbolStateRaw({});
        setResultOperationsRaw(null);
        setSignal({});
        const operationKeys = getOperationStorageKeys('simulation');
        deleteIndexedDBItem(operationKeys.signals).catch((error) => {
            console.error('Erro ao limpar sinais no IndexedDB:', error);
        });
        deleteIndexedDBItem(operationKeys.operations).catch((error) => {
            console.error('Erro ao limpar operacoes no IndexedDB:', error);
        });
    }, [mode]);

    // alternar entre dados de tendência primários e secundários
    const [isTrend, setIsTrend] = React.useState(true);

    // MIGR-F5: make the external store the sole market engine and remove the transition-only hook.
    const [marketEngine] = React.useState(() => createMarketEngine({
        initialSpeed: mode === 'simulation' ? 500 : 50,
        maxSnapshotPoints: 500,
    }));
    const [simulationResetVersion, setSimulationResetVersion] = React.useState(0);
    const resetSimulationState = React.useCallback(() => {
        vpprDataRef.current = [];
        retestPointsStateRef.current = [];
        pontsPartialRef.current = [];
        retestPointsStatePrimaryRef.current = [];
        amrsiDataRef.current = [];
        schrodingerDataRef.current = [];
        if (mode === 'simulation') {
            signalsBySymbolStateRef.current = {};
            resultOperationsRef.current = null;
            setSignalsBySymbolStateRaw({});
            setResultOperationsRaw(null);
        }
        setButtonOperation({ buy: false, sell: false, exit: false });
        setOrderStop('');
        setOrderTakeProfit('');
        localStorage.removeItem('flagsBySymbol');
        const operationKeys = getOperationStorageKeys('simulation');
        deleteIndexedDBItem(operationKeys.signals).catch((error) => {
            console.error('Erro ao limpar sinais no IndexedDB:', error);
        });
        deleteIndexedDBItem(operationKeys.operations).catch((error) => {
            console.error('Erro ao limpar operacoes no IndexedDB:', error);
        });
        setSimulationResetVersion(version => version + 1);
    }, [mode]);
    const marketEngineMountedRef = useRef(false);
    React.useEffect(() => {
        marketEngineMountedRef.current = true;
        return () => {
            marketEngineMountedRef.current = false;
            queueMicrotask(() => {
                if (!marketEngineMountedRef.current) marketEngine.destroy();
            });
        };
    }, [marketEngine]);

    // Salva dados no localStorage
    React.useEffect(() => {
        if (activeSymbol) {
            localStorage.setItem('symbol', activeSymbol);
        };
        if (mode) {
            localStorage.setItem('mode', mode)
        };
    }, [activeSymbol, mode]);


    // Função para enviar os símbolos para o backend
    const addSymbols = async (data) => {
        if (!data.symbol) {
            console.error('Symbol is required to add a new symbol.')
            return
        }
        try {
            const symbol = data.symbol
            const name = data.name
            const active = data.active

            const response = await axios.post(`${urlBackend}/api/add-symbol`, {
                symbol,
                name,
                active
            })
            marketData()
        } catch (error) {
            console.error('Error adding symbol:', error)
        }
    };

    // Função para buscar os símbolos do backend
    const getSymbols = async () => {
        try {
            const response = await axios.get(`${urlBackend}/api/get-symbols`)
            const symbols = response.data.data

            // Pega todos os símbolos para tabs
            setTabs(symbols)

            // pegar apenas os símbolos ativos para a barra de navegação
            const activeSymbols = symbols.filter(s => s.active).map(s => s.symbol)
            setActiveSymbol(...activeSymbols);
        } catch (error) {
            console.error('Error fetching symbols:', error)
        }
    };

    // Função para atualizar o status de um símbolo no backend
    const updateSymbolStatus = async (symbol) => {
        if (!symbol) {
            console.error('Symbol is required to update symbol status.')
            return
        }
        try {
            setActiveSymbol(symbol)
            const response = await axios.post(`${urlBackend}/api/activate-symbol`, { symbol: symbol })
            getSymbols() // Atualiza a lista de símbolos após a atualização do status
        } catch (error) {
            console.error('Error updating symbol status:', error)
        }
    };

    // Função para remover um símbolo do backend
    const removeSymbol = async (id) => {
        try {
            const response = await axios.post(`${urlBackend}/api/remove-symbol`, { id: id })
            getSymbols() // Atualiza a lista de símbolos após a remoção
        } catch (error) {
            console.error('Error removing symbol:', error)
        }
    };

    // Envia as datas para baixar dados para simular
    const dateToSimulation = async (dates) => {
        if (mode !== 'simulation' || !dates) {
            return
        };
        const dateStart = dates.dateStart;
        const dateEnd = dates.dateEnd;
        try {
            await axios.post(`${urlBackend}/api/simulation`, {
                "symbol": activeSymbol,
                "dateStart": dateStart,
                "dateEnd": dateEnd
            })
            const loaded = await marketData()
            if (loaded) resetSimulationState()
            setLoading(true)
        } catch (error) {
            console.error('Error fetching Simulation:', error)
        } finally {
            setDownload(false)
        }
    };

    // Pega os dados de preço e indicadores
    const marketData = async ({ preserveEngine = false } = {}) => {
        const requestFeed = async (name, url) => {
            try {
                const response = await axios.get(url)
                return response.data
            } catch (error) {
                console.error(`Erro ao carregar ${name}`, error)
                return null
            }
        }
        const requestPaginatedFeed = async (name, url) => {
            try {
                let page = 1
                let hasNext = true
                const itemsBySymbol = new Map()

                while (hasNext) {
                    const separator = url.includes('?') ? '&' : '?'
                    const response = await axios.get(
                        `${url}${separator}page=${page}&page_size=10`
                    )
                    const payload = response.data
                    const pageItems = Array.isArray(payload?.data)
                        ? payload.data
                        : payload?.data && typeof payload.data === 'object'
                            ? Object.entries(payload.data).map(([symbol, item]) => ({
                                ...item,
                                symbol,
                            }))
                        : Array.isArray(payload)
                            ? payload
                            : []

                    pageItems.forEach((item) => {
                        const key = item?.symbol || `index:${item?.index}`
                        itemsBySymbol.set(key, item)
                    })

                    const pagination = payload?.pagination
                    if (!pagination) {
                        hasNext = false
                    } else {
                        hasNext = Boolean(pagination.has_next)
                        page = Number(pagination.page || page) + 1
                    }
                }

                return Array.from(itemsBySymbol.values())
            } catch (error) {
                console.error(`Erro ao carregar ${name}`, error)
                return null
            }
        }
        try {
            let nextSources = null

            if (mode === 'real') {
                const [
                    fullPriceData,
                    fullPriceIndex,
                    trendPrimaryData,
                    trendData,
                    vpprData,
                    rsiData,
                    schrodingerData
                ] = await Promise.all([
                    requestPaginatedFeed('price_data', `${urlBackend}/api/price_data?mode=${mode}`),
                    requestPaginatedFeed('price-index', `${urlBackend}/api/get_correlated_index?mode=${mode}&time=5m`),
                    requestFeed('trend-primary', `${urlBackend}/api/trend-primary?mode=${mode}`),
                    requestPaginatedFeed('trend', `${urlBackend}/api/trend?mode=${mode}`),
                    requestPaginatedFeed('vppr', `${urlBackend}/api/vppr?mode=${mode}`),
                    requestPaginatedFeed('rsi', `${urlBackend}/api/rsi?mode=${mode}`),
                    requestPaginatedFeed('schrodinger', `${urlBackend}/api/schrodinger?mode=${mode}`)
                ]);

                nextSources = {
                    fullPrice: fullPriceData,
                    fullPriceIndex: normalizePriceIndexFeed(fullPriceIndex, activeSymbol),
                    trendPrimary: trendPrimaryData,
                    trend: trendData,
                    vppr: vpprData,
                    rsi: rsiData,
                    schrodinger: normalizeSchrodingerFeed(schrodingerData, activeSymbol),
                }
            } else {
                const [
                    fullPriceData,
                    fullPriceIndex,
                    trendPrimaryData,
                    trendData,
                    vpprData,
                    rsiData,
                    schrodingerData
                ] = await Promise.all([
                    requestPaginatedFeed('price_data', `${urlBackend}/api/price_data?mode=${mode}&symbol=${encodeURIComponent(activeSymbol)}`),
                    requestPaginatedFeed('price-index', `${urlBackend}/api/get_correlated_index?mode=${mode}&time=5m&symbol=${encodeURIComponent(activeSymbol)}`),
                    requestFeed('trend-primary', `${urlBackend}/api/trend-primary?mode=${mode}&symbol=${activeSymbol}`),
                    requestPaginatedFeed('trend', `${urlBackend}/api/trend?mode=${mode}&symbol=${encodeURIComponent(activeSymbol)}`),
                    requestPaginatedFeed('vppr', `${urlBackend}/api/vppr?mode=${mode}&symbol=${encodeURIComponent(activeSymbol)}`),
                    requestPaginatedFeed('rsi', `${urlBackend}/api/rsi?mode=${mode}&symbol=${encodeURIComponent(activeSymbol)}`),
                    requestPaginatedFeed('schrodinger', `${urlBackend}/api/schrodinger?mode=${mode}&symbol=${encodeURIComponent(activeSymbol)}`)
                ]);

                nextSources = {
                    fullPrice: fullPriceData,
                    fullPriceIndex: normalizePriceIndexFeed(fullPriceIndex, activeSymbol),
                    trendPrimary: trendPrimaryData,
                    trend: trendData,
                    vppr: vpprData,
                    rsi: rsiData,
                    schrodinger: normalizeSchrodingerFeed(schrodingerData, activeSymbol),

                }
            }

            if (!nextSources?.fullPrice) {
                throw new Error('price_data não carregou; o motor incremental precisa do fullPrice como relógio principal.')
            }


            if (preserveEngine) {
                const updateOptions = {
                    autoContinue: mode === 'real',
                    followLatest: mode === 'real',
                };
                marketEngine.updateSources(nextSources, updateOptions);
            } else {
                const loadOptions = { autoStart: mode === 'real' };
                marketEngine.loadSources(nextSources, loadOptions);
            }
            return true;
        } catch (error) {
            console.error("Erro ao carregar dados", error)
            return false;
        }
    };

    // Função para atualizar os dados a cada 5 minutos no modo real
    const refreshMarketData = async ({ preserveEngine = false } = {}) => {
        if (mode !== 'real') return

        try {
            await Promise.all([
                getSymbols(),
                marketData({ preserveEngine })
            ])
        } catch (error) {
            console.error('Error refreshing data:', error)
        }
    }


    //=================================//Usuário//=================================//
    // envia credenciais de login
    const loginUser = async (email, password) => {
        if (!email || !password) return;

        const payload = {
            email: email,
            password: password
        }

        try {
            const response = await axios.post(`${urlBackendSite}/api/auth/login`, payload, {
                withCredentials: true,
            });
            if (response.data.success) {
                setTimeout(() => {
                    navigate('/');
                }, 1000);
                setIsAuthenticated(true);
            }
        } catch (error) {
            console.error('Error logging in:', error)
        }
    };

    // Função para buscar os dados do usuário
    const UserData = async () => {
        try {
            const response = await axios.get(`${urlBackendSite}/api/user/data`, {
                withCredentials: true,
            });
            setUserData(response.data);
        } catch (error) {
            console.error('Error fetching user data:', error);
            throw error;
        }
    };


    // Função para verificar a autenticação do usuário
    const privateRoutes = ["/OperatingPanel", "/", "/Login"];
    const checkAuthentication = async () => {
        /*if (!privateRoutes.includes(pathname)) {
            return;
        };*/
        try {
            await axios.get(`${urlBackendSite}/api/auth/is-auth`, {
                withCredentials: true,
            });

            /*   if (!data.success) {
                   setIsAuthenticated(false);
                   navigate("/Login");
               } else {
                   setIsAuthenticated(true);
                   UserData();
               }*/

        } catch (error) {
            console.error("Error checking authentication:", error);
        }
    };

    // Função para abrir o PopUpConfirm de logout
    const openLogoutConfirm = () => {
        setActionType('logout')
        setShowPopUp(true)
    }
    // Função para deslogar o usuário
    const logoutUser = async () => {
        try {
            const { data } = await axios.post(`${urlBackendSite}/api/auth/logout`, {}, {
                withCredentials: true,
            });

            if (data.success) {
                setIsAuthenticated(false);
                setUserData(false);
                navigate('/Login');
            }
        } catch (error) {
            console.error('Error logging out:', error);
        }
    }

    const sendOperationData = React.useCallback(async (resultOperations, signalsBySymbolState) => {
        try {
            const operations = await resultOperations;

            if (hasStoredData(operations)) {
                resultOperationsRef.current = operations;
                setResultOperationsRaw(operations);
            } else {
                resultOperationsRef.current = null;
                setResultOperationsRaw(null);
            }

            if (hasStoredData(signalsBySymbolState)) {
                signalsBySymbolStateRef.current = signalsBySymbolState;
                setSignalsBySymbolStateRaw(signalsBySymbolState);
            } else {
                signalsBySymbolStateRef.current = {};
                setSignalsBySymbolStateRaw({});
            }
        } catch (error) {
            console.error('Erro ao processar dados das operacoes:', error);
        }

        return null;
    }, []);


    // Salva dados da operação no IndexedDB e data de simulação
    React.useEffect(() => {
        if (operationDataHydrated) {
            const operationKeys = getOperationStorageKeys(mode);

            if (hasStoredData(resultOperations)) {
                setIndexedDBItem(operationKeys.operations, resultOperations).catch((error) => {
                    console.error('Erro ao salvar operacoes no IndexedDB:', error);
                });
            } else {
                deleteIndexedDBItem(operationKeys.operations).catch((error) => {
                    console.error('Erro ao limpar operacoes no IndexedDB:', error);
                });
            }

            if (hasStoredData(signalsBySymbolState)) {
                setIndexedDBItem(operationKeys.signals, signalsBySymbolState).catch((error) => {
                    console.error('Erro ao salvar sinais no IndexedDB:', error);
                });
            } else {
                deleteIndexedDBItem(operationKeys.signals).catch((error) => {
                    console.error('Erro ao limpar sinais no IndexedDB:', error);
                });
            }
        }

        if (hasStoredData(signal)) {
            localStorage.setItem("signal", JSON.stringify(signal));
        }
        if (hasStoredData(dates)) {
            localStorage.setItem("dates", JSON.stringify(
                Array.isArray(dates) ? dates.map(d => new Date(d).toISOString()) : new Date(dates).toISOString()
            ));
        }

        localStorage.setItem("loading", JSON.stringify(loading));
    }, [mode, operationDataHydrated, resultOperations, signalsBySymbolState, signal, dates, loading]);

    // Carrega os dados quando o componente é montado
    React.useEffect(() => {
        async function loadData() {
            try {
                await Promise.all([
                    getSymbols(),
                    marketData()
                ])
            } catch (error) {
                console.error('Error loading data:', error)
            }
        }
        loadData()
    }, []);

    // checkAuthentication é chamado quando o componente é montado e quando a rota muda
    React.useEffect(() => {
        try {
            checkAuthentication();
        } catch (error) {
            console.error('Error checking authentication:', error);
        }
    }, [navigate, pathname]);


    // Configura o refresh automático dos dados a cada 5 minutos no modo real
    React.useEffect(() => {
        if (mode !== 'real') return undefined;

        let refreshTimeout = null;
        let cancelled = false;

        const scheduleNextRefresh = () => {
            refreshTimeout = setTimeout(async () => {
                if (cancelled) return;

                await refreshMarketData({ preserveEngine: true });
                scheduleNextRefresh();
            }, getNextFiveMinuteBoundaryDelay());
        }

        scheduleNextRefresh();

        return () => {
            cancelled = true;
            clearTimeout(refreshTimeout);
        }
    }, [mode]);
    setInterval(() => {
        performance.clearMeasures();
        performance.clearMarks();
    }, 5000);

    //Define o valor do contexto a ser fornecido aos componentes filhos
    // MIGR-F4: keep market feeds out of ContextGraphics so only engine subscribers rerender on ticks.
    const contextValue = {
        // usuário
        loginUser,
        userData,
        logoutUser,
        showPopUp,
        setShowPopUp,
        actionType,
        setActionType,
        openLogoutConfirm,

        setMode,
        mode,
        tabs,
        setTabs,
        // Datas para simular
        dates,
        setDates,

        // Seleção de símbolos
        activeSymbol,
        setActiveSymbol,
        addSymbols,
        removeSymbol,
        updateSymbolStatus,

        // Indicadores simulação
        // Simulação
        dateToSimulation,
        simulationResetVersion,
        resetSimulationState,
        // Carregamento
        download,
        setDownload,
        loading,
        setLoading,
        marketData,
        // tables de movimento
        movementTables,
        setMovementTables,

        // Indicadores para operações
        // vppr
        vpprDataRef,
        // Classificação primária
        retestPointsStatePrimaryRef,
        // classificação secundaria
        retestPointsStateRef,
        // Pontos de parcial
        pontsPartialRef,
        // Amrsi
        amrsiDataRef,
        // schrodinger
        schrodingerDataRef,

        // Botão de compra e venda
        buttonOperation,
        setButtonOperation,

        //Notão para alternar dados de tendência no gráfico
        isTrend,
        setIsTrend,

        // Sinais de operações
        signalsBySymbolState,
        setSignalsBySymbolState,

        // Pega os resultados das operações
        resultOperations,
        setResultOperations,
        signal,
        setSignal,
        sendOperationData,

        // dados de tamanho da negociação
        setBalanceAndRisk,
        balanceAndRisk,
        orderStop,
        setOrderStop,
        orderTakeProfit,
        setOrderTakeProfit
    }

    return (
        <MarketEngineProvider engine={marketEngine}>
            <ContextGraphics.Provider value={contextValue}>
                <EngineResetStateCleanup onReset={clearStateOnEngineReset} />
                {children}
            </ContextGraphics.Provider>
        </MarketEngineProvider>
    )
}
