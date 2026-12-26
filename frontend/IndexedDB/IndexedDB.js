const DATABASE_NAME = 'NextAtonTrading';
const DATABASE_VERSION = 1;
const STORE_NAME = 'appState';

let databasePromise;
let writeQueue = Promise.resolve();

const openDatabase = () => {
    if (typeof indexedDB === 'undefined') {
        return Promise.reject(new Error('IndexedDB is not available in this environment'));
    }

    if (!databasePromise) {
        databasePromise = new Promise((resolve, reject) => {
            const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);

            request.onupgradeneeded = () => {
                const database = request.result;
                if (!database.objectStoreNames.contains(STORE_NAME)) {
                    database.createObjectStore(STORE_NAME);
                }
            };

            request.onsuccess = () => {
                const database = request.result;
                database.onversionchange = () => database.close();
                resolve(database);
            };

            request.onerror = () => reject(request.error);
            request.onblocked = () => reject(new Error('IndexedDB connection was blocked'));
        });
    }

    return databasePromise;
};

export const getIndexedDBItem = async (key) => {
    const database = await openDatabase();

    return new Promise((resolve, reject) => {
        const transaction = database.transaction(STORE_NAME, 'readonly');
        const request = transaction.objectStore(STORE_NAME).get(key);

        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
};

export const setIndexedDBItem = async (key, value) => {
    const write = writeQueue.then(async () => {
        const database = await openDatabase();

        return new Promise((resolve, reject) => {
            const transaction = database.transaction(STORE_NAME, 'readwrite');
            transaction.objectStore(STORE_NAME).put(value, key);

            transaction.oncomplete = () => resolve();
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error);
        });
    });

    writeQueue = write.catch(() => undefined);
    return write;
};

export const deleteIndexedDBItem = async (key) => {
    const write = writeQueue.then(async () => {
        const database = await openDatabase();

        return new Promise((resolve, reject) => {
            const transaction = database.transaction(STORE_NAME, 'readwrite');
            transaction.objectStore(STORE_NAME).delete(key);

            transaction.oncomplete = () => resolve();
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error);
        });
    });

    writeQueue = write.catch(() => undefined);
    return write;
};