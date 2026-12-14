/**
 * Controller for 52-week range endpoints
 */
const axios = require('axios');
const { supabase } = require('../config/supabase');
const { fetchLiveMarketData } = require('../services/liveNepseService');
const {
    getAllRangeRecords,
    getRangeRecord,
    upsertRangeRecords,
    createNotification,
    getNotifications,
    compareWithLiveData,
    updateNoteForSymbol,
    bulkUpdateRangeRecords
} = require('../services/fiftyTwoWeekService');
const {
    calculate52WeekRange,
    batchCalculate52WeekRange,
    getAllSymbols
} = require('../services/historicalDataService');
const {
    fetchMarketStatus,
    getCurrentDateInNepal,
    getLastCompletedTradingDay,
    normalizeSymbol,
    calculateDistance,
    formatNearNote
} = require('../utils/marketUtils');

const NEAR_THRESHOLD = parseFloat(process.env.NEAR_52_WEEK_PERCENT) || 5;

/**
 * GET /check-52-week-hit
 * Check for 52-week high/low hits based on live market data
 * To be called by cronjob.org during trading hours
 */
const check52WeekHit = async (req, res) => {
    try {
        const marketStatus = await fetchMarketStatus();
        if (!marketStatus || marketStatus.today !== 'open') {
            return res.status(200).json({
                success: true,
                message: 'Today is not a trading day, skipping hit check',
                data: {
                    checked: 0,
                    high_hits: 0,
                    low_hits: 0,
                    new_notifications: 0,
                    today: marketStatus?.today || 'unknown',
                    status: marketStatus?.status || 'unknown'
                }
            });
        }


        // Fetch live market data
        let liveData;
        try {
            liveData = await fetchLiveMarketData();
        } catch (error) {
            return res.status(502).json({
                success: false,
                message: `Unable to fetch live NEPSE data: ${error.message}`
            });
        }

        if (!liveData || liveData.length === 0) {
            return res.status(502).json({
                success: false,
                message: 'Empty response from live NEPSE API'
            });
        }

        // Fetch existing 52-week range records
        let rangeRecords;
        try {
            rangeRecords = await getAllRangeRecords();
        } catch (error) {
            return res.status(500).json({
                success: false,
                message: `Failed to fetch 52-week range data: ${error.message}`
            });
        }

        // Compare and detect hits
        const results = await compareWithLiveData(liveData, rangeRecords);

        return res.status(200).json({
            success: true,
            message: '52-week hit check completed',
            data: {
                checked: results.checked,
                high_hits: results.highHits,
                low_hits: results.lowHits,
                new_notifications: results.newNotifications,
                notifications: results.notifications.slice(0, 20),
                errors: results.errors
            }
        });

    } catch (error) {
        console.error('Error in check52WeekHit:', error);
        return res.status(500).json({
            success: false,
            message: `Internal server error: ${error.message}`
        });
    }
};

/**
 * GET /check-trading-near
 * Check if stocks are trading near 52-week high/low
 * To be called by cronjob.org during trading hours
 */
/**
 * GET /check-trading-near
 * Check if stocks are trading near 52-week high/low
 * To be called by cronjob.org during trading hours
 */
/**
 * GET /check-trading-near
 * Check if stocks are trading near 52-week high/low
 * To be called by cronjob.org during trading hours
 */
const checkTradingNear = async (req, res) => {
    try {
        const marketStatus = await fetchMarketStatus();
        if (!marketStatus || marketStatus.today !== 'open') {
            return res.status(200).json({
                success: true,
                message: 'Today is not a trading day, skipping trading near check',
                data: {
                    threshold: NEAR_THRESHOLD,
                    total_processed: 0,
                    note_updates: 0,
                    updated: 0,
                    results: [],
                    today: marketStatus?.today || 'unknown',
                    status: marketStatus?.status || 'unknown'
                }
            });
        }

        const { symbol } = req.query;

        // Fetch live market data
        let liveData;
        try {
            liveData = await fetchLiveMarketData();
        } catch (error) {
            return res.status(502).json({
                success: false,
                message: `Unable to fetch live NEPSE data: ${error.message}`
            });
        }

        if (!liveData || liveData.length === 0) {
            return res.status(502).json({
                success: false,
                message: 'Empty response from live NEPSE API'
            });
        }

        // Fetch 52-week range records
        let rangeRecords;
        try {
            if (symbol) {
                const record = await getRangeRecord(symbol);
                rangeRecords = record ? [record] : [];
            } else {
                rangeRecords = await getAllRangeRecords();
            }
        } catch (error) {
            return res.status(500).json({
                success: false,
                message: `Failed to fetch 52-week range data: ${error.message}`
            });
        }

        // Create map for faster lookup
        const rangeMap = new Map();
        rangeRecords.forEach(record => {
            rangeMap.set(record.symbol, record);
        });

        // Process each stock
        const updates = [];
        const results = [];

        for (const stock of liveData) {
            const rangeRecord = rangeMap.get(stock.symbol);
            if (!rangeRecord || rangeRecord['52_week_high'] === null || rangeRecord['52_week_low'] === null) {
                continue;
            }

            const ltp = stock.ltp;
            if (ltp === null) {
                continue;
            }

            const high = rangeRecord['52_week_high'];
            const low = rangeRecord['52_week_low'];

            // Calculate distances (using absolute values)
            const distanceHigh = calculateDistance(ltp, high);
            const distanceLow = calculateDistance(ltp, low);

            // Check if within threshold (using absolute distance values)
            const isNearHigh = distanceHigh !== null && distanceHigh <= NEAR_THRESHOLD;
            const isNearLow = distanceLow !== null && distanceLow <= NEAR_THRESHOLD;

            // Determine the appropriate note using formatNearNote
            const newNote = formatNearNote(stock.symbol, isNearHigh, isNearLow);

            // Get current note
            const currentNote = rangeRecord.note;

            // Update if note has changed
            if (currentNote !== newNote) {
                updates.push({
                    symbol: stock.symbol,
                    note: newNote
                });
            }

            // Build result object for response
            results.push({
                symbol: stock.symbol,
                ltp: ltp,
                high: high,
                low: low,
                distance_high: distanceHigh,
                distance_low: distanceLow,
                is_near_high: isNearHigh,
                is_near_low: isNearLow,
                current_note: currentNote,
                new_note: newNote
            });
        }

        // Apply updates
        let updateResult = { updated: 0, skipped: 0, errors: [] };
        if (updates.length > 0) {
            try {
                updateResult = await bulkUpdateRangeRecords(updates);
            } catch (error) {
                console.error('Error updating notes:', error);
                updateResult.errors.push({ error: error.message });
            }
        }

        return res.status(200).json({
            success: true,
            message: 'Trading near check completed',
            data: {
                threshold: NEAR_THRESHOLD,
                total_processed: results.length,
                note_updates: updates.length,
                updated: updateResult.updated || 0,
                results: results.slice(0, 100)
            }
        });

    } catch (error) {
        console.error('Error in checkTradingNear:', error);
        return res.status(500).json({
            success: false,
            message: `Internal server error: ${error.message}`
        });
    }
};

/**
 * GET /52-week-range
 * Fetch 52-week range data
 */
const get52WeekRange = async (req, res) => {
    try {
        const { symbol } = req.query;

        if (symbol) {
            const record = await getRangeRecord(symbol);
            if (!record) {
                return res.status(404).json({
                    success: false,
                    message: `Symbol ${symbol} not found`
                });
            }
            return res.status(200).json({
                success: true,
                data: record
            });
        }

        const records = await getAllRangeRecords();
        return res.status(200).json({
            success: true,
            data: records
        });

    } catch (error) {
        console.error('Error in get52WeekRange:', error);
        return res.status(500).json({
            success: false,
            message: `Failed to fetch 52-week range data: ${error.message}`
        });
    }
};

/**
 * GET /52-week-notifications
 * Fetch notifications
 */
const getNotificationsHandler = async (req, res) => {
    try {
        const { symbol, type, date, limit, offset } = req.query;

        const filters = {
            symbol: symbol,
            type: type,
            date: date,
            limit: limit ? parseInt(limit) : 50,
            offset: offset ? parseInt(offset) : 0
        };

        const notifications = await getNotifications(filters);

        return res.status(200).json({
            success: true,
            data: notifications,
            pagination: {
                limit: filters.limit,
                offset: filters.offset,
                total: notifications.length
            }
        });

    } catch (error) {
        console.error('Error in getNotificationsHandler:', error);
        return res.status(500).json({
            success: false,
            message: `Failed to fetch notifications: ${error.message}`
        });
    }
};

/**
 * POST /52-week-range/update
 * Update/upsert 52-week range data
 * Can be called manually or via cronjob.org
 */
const update52WeekRangeData = async (req, res) => {
    try {
        const { stocks } = req.body;

        // Validate input
        if (!stocks || !Array.isArray(stocks) || stocks.length === 0) {
            return res.status(400).json({
                success: false,
                message: 'Invalid input: stocks array is required'
            });
        }

        // Validate each stock
        const validStocks = stocks.filter(stock => {
            return stock.symbol &&
                stock['52_week_high'] !== undefined &&
                stock['52_week_low'] !== undefined;
        });

        if (validStocks.length === 0) {
            return res.status(400).json({
                success: false,
                message: 'No valid stocks provided'
            });
        }

        const result = await upsertRangeRecords(validStocks);

        return res.status(200).json({
            success: true,
            message: result.message,
            data: {
                processed: validStocks.length,
                data: result.data
            }
        });

    } catch (error) {
        console.error('Error in update52WeekRangeData:', error);
        return res.status(500).json({
            success: false,
            message: `Failed to update 52-week range data: ${error.message}`
        });
    }
};

/**
 * POST /update-52-week-range
 * End-of-day 52-week range update
 * To be called by cronjob.org after market close (3:30 PM NPT)
 */
const updateEndOfDay52WeekRange = async (req, res) => {
    try {
        // Get the trading date to process
        const tradingDate = req.body.tradingDate || getLastCompletedTradingDay();

        if (!tradingDate) {
            return res.status(400).json({
                success: false,
                message: 'Unable to determine trading date'
            });
        }

        // Get all symbols from the range table
        let symbols;
        try {
            symbols = await getAllSymbols();
        } catch (error) {
            return res.status(500).json({
                success: false,
                message: `Failed to fetch symbols: ${error.message}`
            });
        }

        if (!symbols || symbols.length === 0) {
            return res.status(200).json({
                success: true,
                message: 'No symbols to process',
                data: {
                    trading_date: tradingDate,
                    processed: 0,
                    updated: 0,
                    unchanged: 0,
                    skipped: 0,
                    errors: 0
                }
            });
        }

        // Calculate 52-week range for all symbols
        const calculationResult = await batchCalculate52WeekRange(symbols, tradingDate);

        // Prepare updates
        const updates = [];
        let unchanged = 0;
        let skipped = 0;

        // Fetch current records to compare
        const currentRecords = await getAllRangeRecords();
        const currentMap = new Map();
        currentRecords.forEach(record => {
            currentMap.set(record.symbol, record);
        });

        for (const result of calculationResult.results) {
            if (!result.hasData || result.high === null || result.low === null) {
                skipped++;
                continue;
            }

            const current = currentMap.get(result.symbol);
            if (!current) {
                skipped++;
                continue;
            }

            const currentHigh = current['52_week_high'];
            const currentLow = current['52_week_low'];

            // Check if values have changed
            const highChanged = Math.abs(currentHigh - result.high) > 0.001;
            const lowChanged = Math.abs(currentLow - result.low) > 0.001;

            if (highChanged || lowChanged) {
                updates.push({
                    symbol: result.symbol,
                    '52_week_high': result.high,
                    '52_week_low': result.low
                });
            } else {
                unchanged++;
            }
        }

        // Apply updates
        let updateResult = { updated: 0, errors: [] };
        if (updates.length > 0) {
            try {
                updateResult = await bulkUpdateRangeRecords(updates);
            } catch (error) {
                console.error('Error updating ranges:', error);
                updateResult.errors.push({ error: error.message });
            }
        }

        return res.status(200).json({
            success: true,
            message: '52-week range update completed',
            data: {
                trading_date: tradingDate,
                processed: symbols.length,
                updated: updates.length,
                unchanged: unchanged,
                skipped: skipped + calculationResult.errors.length,
                errors: calculationResult.errors.length + updateResult.errors.length,
                details: {
                    calculation_errors: calculationResult.errors,
                    update_errors: updateResult.errors
                }
            }
        });

    } catch (error) {
        console.error('Error in updateEndOfDay52WeekRange:', error);
        return res.status(500).json({
            success: false,
            message: `Failed to update 52-week range: ${error.message}`
        });
    }
};

/**
 * GET /52-week-range/status
 * Get status of 52-week range data
 */
const get52WeekRangeStatus = async (req, res) => {
    try {
        // Get count of records
        const records = await getAllRangeRecords();

        // Get latest notification date
        const latestNotification = await supabase
            .from('52_week_notification')
            .select('created_at')
            .order('created_at', { ascending: false })
            .limit(1);

        const lastCompletedDay = getLastCompletedTradingDay();
        const marketStatus = await fetchMarketStatus();

        return res.status(200).json({
            success: true,
            data: {
                last_updated: records.length > 0 ? records[0].updated_at : null,
                symbols: records.length,
                last_completed_trading_day: lastCompletedDay,
                latest_notification: latestNotification.data && latestNotification.data.length > 0
                    ? latestNotification.data[0].created_at
                    : null,
                near_threshold: NEAR_THRESHOLD,
                market_status: marketStatus,
                current_time: new Date().toISOString()
            }
        });

    } catch (error) {
        console.error('Error in get52WeekRangeStatus:', error);
        return res.status(500).json({
            success: false,
            message: `Failed to get status: ${error.message}`
        });
    }
};

/**
 * POST /api/update-range-from-live
 * Update 52-week range based on live market API data
 * Checks open, high, low, LTP and updates range if breached
 */
const updateRangeFromLive = async (req, res) => {
    try {
        // 1. Fetch live market data
        let liveData;
        try {
            liveData = await fetchLiveMarketData();
        } catch (error) {
            return res.status(502).json({
                success: false,
                message: `Unable to fetch live NEPSE data: ${error.message}`
            });
        }

        if (!liveData || liveData.length === 0) {
            return res.status(502).json({
                success: false,
                message: 'Empty response from live NEPSE API'
            });
        }

        // 2. Fetch existing 52-week range records
        let rangeRecords;
        try {
            rangeRecords = await getAllRangeRecords();
        } catch (error) {
            return res.status(500).json({
                success: false,
                message: `Failed to fetch 52-week range data: ${error.message}`
            });
        }

        // 3. Create map for faster lookup
        const rangeMap = new Map();
        rangeRecords.forEach(record => {
            rangeMap.set(record.symbol, record);
        });

        // 4. Process each stock from live data
        const updates = [];
        const newHighs = [];
        const newLows = [];
        const errors = [];
        const pendingNotifications = [];
        let processed = 0;

        for (const stock of liveData) {
            try {
                const rangeRecord = rangeMap.get(stock.symbol);

                // Skip if no 52-week range data available
                if (!rangeRecord) {
                    continue;
                }

                processed++;

                const currentHigh = parseFloat(rangeRecord['52_week_high']);
                const currentLow = parseFloat(rangeRecord['52_week_low']);
                const currentLtp = rangeRecord.ltp !== null && rangeRecord.ltp !== undefined
                    ? parseFloat(rangeRecord.ltp)
                    : null;

                // Skip if current values are null or invalid
                if (isNaN(currentHigh) || isNaN(currentLow)) {
                    continue;
                }

                const ltpChanged = stock.ltp !== null && (
                    currentLtp === null || isNaN(currentLtp) || Math.abs(currentLtp - stock.ltp) > 0.001
                );

                let newHigh = currentHigh;
                let newLow = currentLow;
                let highBreached = false;
                let lowBreached = false;
                let highBreachPrice = null;
                let lowBreachPrice = null;

                // Check if ANY live value breaches the current 52-week high
                // Priority: highPrice > LTP > openPrice
                if (stock.high !== null && stock.high > currentHigh) {
                    newHigh = stock.high;
                    highBreached = true;
                    highBreachPrice = stock.high;
                } else if (stock.ltp !== null && stock.ltp > currentHigh) {
                    newHigh = stock.ltp;
                    highBreached = true;
                    highBreachPrice = stock.ltp;
                } else if (stock.open !== null && stock.open > currentHigh) {
                    newHigh = stock.open;
                    highBreached = true;
                    highBreachPrice = stock.open;
                }

                // Check if ANY live value breaches the current 52-week low
                // Priority: lowPrice < LTP < openPrice
                if (stock.low !== null && stock.low < currentLow) {
                    newLow = stock.low;
                    lowBreached = true;
                    lowBreachPrice = stock.low;
                } else if (stock.ltp !== null && stock.ltp < currentLow) {
                    newLow = stock.ltp;
                    lowBreached = true;
                    lowBreachPrice = stock.ltp;
                } else if (stock.open !== null && stock.open < currentLow) {
                    newLow = stock.open;
                    lowBreached = true;
                    lowBreachPrice = stock.open;
                }

                // Update if range breached OR LTP changed
                if (highBreached || lowBreached || ltpChanged) {
                    const updateData = {
                        symbol: stock.symbol,
                        '52_week_high': highBreached ? newHigh : currentHigh,
                        '52_week_low': lowBreached ? newLow : currentLow,
                        ltp: stock.ltp !== null ? stock.ltp : currentLtp,
                        note: rangeRecord.note ?? null,
                        updated_at: new Date().toISOString()
                    };

                    updates.push(updateData);

                    const tradingDate = new Date().toISOString().split('T')[0];

                    // Track for response & queue notifications
                    if (highBreached) {
                        newHighs.push({
                            symbol: stock.symbol,
                            old_high: currentHigh,
                            new_high: newHigh,
                            breached_by: highBreachPrice
                        });
                        if (highBreachPrice !== null) {
                            pendingNotifications.push(
                                createNotification(stock.symbol, highBreachPrice, 'HIGH', tradingDate)
                                    .catch(err => errors.push({ symbol: stock.symbol, error: err.message }))
                            );
                        }
                    }
                    if (lowBreached) {
                        newLows.push({
                            symbol: stock.symbol,
                            old_low: currentLow,
                            new_low: newLow,
                            breached_by: lowBreachPrice
                        });
                        if (lowBreachPrice !== null) {
                            pendingNotifications.push(
                                createNotification(stock.symbol, lowBreachPrice, 'LOW', tradingDate)
                                    .catch(err => errors.push({ symbol: stock.symbol, error: err.message }))
                            );
                        }
                    }
                }

            } catch (error) {
                errors.push({
                    symbol: stock.symbol,
                    error: error.message
                });
            }
        }

        // 5. Apply all updates in a single batch upsert and send notifications
        let updateResult = { updated: 0, errors: [] };
        if (updates.length > 0) {
            try {
                const result = await upsertRangeRecords(updates);
                updateResult.updated = result.data ? result.data.length : updates.length;
            } catch (error) {
                console.error('Error updating ranges:', error);
                updateResult.errors.push({ error: error.message });
            }
        }

        if (pendingNotifications.length > 0) {
            await Promise.allSettled(pendingNotifications);
        }

        // 6. Return response
        return res.status(200).json({
            success: true,
            message: '52-week range updated from live data',
            data: {
                processed: processed,
                total_live_stocks: liveData.length,
                ranges_updated: updateResult.updated || 0,
                attempted_updates: updates.length,
                new_highs: newHighs.length,
                new_lows: newLows.length,
                errors: errors.length + (updateResult.errors?.length || 0),
                details: {
                    new_highs: newHighs.slice(0, 20), // First 20 for response
                    new_lows: newLows.slice(0, 20),
                    errors: errors.slice(0, 20),
                    update_result: updateResult
                }
            }
        });

    } catch (error) {
        console.error('Error in updateRangeFromLive:', error);
        return res.status(500).json({
            success: false,
            message: `Internal server error: ${error.message}`
        });
    }
};

/**
 * GET /market-status
 * Get current market status from the API
 */
const getMarketStatus = async (req, res) => {
    try {
        const status = await fetchMarketStatus();

        return res.status(200).json({
            success: true,
            data: {
                api_status: status,
                current_time: new Date().toISOString()
            }
        });
    } catch (error) {
        console.error('Error in getMarketStatus:', error);
        return res.status(500).json({
            success: false,
            message: `Failed to get market status: ${error.message}`
        });
    }
};

/**
 * Fetch 52-week high/low data from ShareHub Nepal API
 */
const fetchShareHub52WeekData = async () => {
    const SHAREHUB_API = 'https://sharehubnepal.com/data/api/v1/price-history/52w-high-low';

    try {
        const response = await axios.get(SHAREHUB_API, {
            timeout: 30000,
            headers: {
                'Accept': 'application/json',
                'User-Agent': 'NEPSE-52Week-Backend/1.0'
            }
        });

        if (!response.data || !response.data.success || !Array.isArray(response.data.data)) {
            throw new Error('Invalid response from ShareHub API');
        }

        return response.data.data;
    } catch (error) {
        if (error.code === 'ECONNABORTED') {
            throw new Error('ShareHub API timeout');
        }
        if (error.response) {
            throw new Error(`ShareHub API error: ${error.response.status}`);
        }
        throw new Error(`Failed to fetch ShareHub data: ${error.message}`);
    }
};

/**
 * POST /api/update-52-week-from-sharehub
 * Update 52-week high/low columns from ShareHub Nepal API
 */
const update52WeekFromShareHub = async (req, res) => {
    try {
        // 1. Fetch data from ShareHub
        let shareHubData;
        try {
            shareHubData = await fetchShareHub52WeekData();
        } catch (error) {
            return res.status(502).json({
                success: false,
                message: `Failed to fetch ShareHub data: ${error.message}`
            });
        }

        if (!shareHubData || shareHubData.length === 0) {
            return res.status(502).json({
                success: false,
                message: 'Empty response from ShareHub API'
            });
        }

        // 2. Fetch existing 52-week range records to compare
        let existingRecords;
        try {
            existingRecords = await getAllRangeRecords();
        } catch (error) {
            return res.status(500).json({
                success: false,
                message: `Failed to fetch existing records: ${error.message}`
            });
        }

        // 3. Create a map of existing records for fast lookup
        const existingMap = new Map();
        existingRecords.forEach(record => {
            existingMap.set(record.symbol, record);
        });

        // 4. Prepare updates
        const updates = [];
        const newRecords = [];
        const changes = {
            high_updated: [],
            low_updated: [],
            new_symbols: []
        };
        let skipped = 0;
        let unchanged = 0;

        for (const stock of shareHubData) {
            try {
                const symbol = stock.symbol?.toString().trim().toUpperCase();
                const newHigh = stock.fiftyTwoWeekHigh;
                const newLow = stock.fiftyTwoWeekLow;
                const ltp = stock.lastTradedPrice;

                // Validate required fields
                if (!symbol || newHigh === null || newHigh === undefined ||
                    newLow === null || newLow === undefined) {
                    skipped++;
                    continue;
                }

                // Validate numeric values
                const parsedHigh = parseFloat(newHigh);
                const parsedLow = parseFloat(newLow);
                const parsedLtp = ltp !== null && ltp !== undefined ? parseFloat(ltp) : null;

                if (isNaN(parsedHigh) || isNaN(parsedLow) || parsedHigh <= 0 || parsedLow <= 0) {
                    skipped++;
                    continue;
                }

                const existing = existingMap.get(symbol);

                if (existing) {
                    // Check if values have changed
                    const currentHigh = parseFloat(existing['52_week_high']);
                    const currentLow = parseFloat(existing['52_week_low']);

                    const highChanged = isNaN(currentHigh) || Math.abs(currentHigh - parsedHigh) > 0.001;
                    const lowChanged = isNaN(currentLow) || Math.abs(currentLow - parsedLow) > 0.001;

                    if (highChanged || lowChanged) {
                        updates.push({
                            symbol: symbol,
                            '52_week_high': parsedHigh,
                            '52_week_low': parsedLow,
                            ltp: parsedLtp ?? existing.ltp ?? null,
                            note: existing.note ?? null,
                            updated_at: new Date().toISOString()
                        });

                        // Track changes for response
                        if (highChanged) {
                            changes.high_updated.push({
                                symbol,
                                old: currentHigh,
                                new: parsedHigh
                            });
                        }
                        if (lowChanged) {
                            changes.low_updated.push({
                                symbol,
                                old: currentLow,
                                new: parsedLow
                            });
                        }
                    } else {
                        unchanged++;
                    }
                } else {
                    // New symbol - check if we should create it
                    newRecords.push({
                        symbol: symbol,
                        ltp: parsedLtp,
                        '52_week_high': parsedHigh,
                        '52_week_low': parsedLow,
                        note: null,
                        created_at: new Date().toISOString(),
                        updated_at: new Date().toISOString()
                    });
                    changes.new_symbols.push(symbol);
                }
            } catch (error) {
                skipped++;
            }
        }

        // 5. Apply updates to existing records in a single batch upsert (preserving note)
        let updateResult = { updated: 0, errors: [] };
        if (updates.length > 0) {
            try {
                const result = await upsertRangeRecords(updates);
                updateResult.updated = result.data ? result.data.length : updates.length;
            } catch (error) {
                console.error('Error updating ranges:', error);
                updateResult.errors.push({ error: error.message });
            }
        }

        // 6. Insert new records
        let insertResult = { inserted: 0, errors: [] };
        if (newRecords.length > 0) {
            try {
                const result = await upsertRangeRecords(newRecords);
                insertResult.inserted = result.data ? result.data.length : newRecords.length;
            } catch (error) {
                console.error('Error inserting new records:', error);
                insertResult.errors.push({ error: error.message });
            }
        }

        // 7. Return response
        return res.status(200).json({
            success: true,
            message: '52-week data updated from ShareHub',
            data: {
                source: 'sharehubnepal.com',
                total_from_source: shareHubData.length,
                processed: shareHubData.length - skipped,
                skipped: skipped,
                unchanged: unchanged,
                updated: updateResult.updated,
                new_symbols_added: insertResult.inserted,
                errors: updateResult.errors.length + insertResult.errors.length,
                details: {
                    high_updated: changes.high_updated.slice(0, 30),
                    low_updated: changes.low_updated.slice(0, 30),
                    new_symbols: changes.new_symbols.slice(0, 30),
                    errors: [...updateResult.errors, ...insertResult.errors].slice(0, 20)
                }
            }
        });

    } catch (error) {
        console.error('Error in update52WeekFromShareHub:', error);
        return res.status(500).json({
            success: false,
            message: `Internal server error: ${error.message}`
        });
    }
};

module.exports = {
    check52WeekHit,
    checkTradingNear,
    get52WeekRange,
    getNotificationsHandler,
    update52WeekRangeData,
    updateEndOfDay52WeekRange,
    update52WeekFromShareHub,
    updateRangeFromLive,
    get52WeekRangeStatus,
    getMarketStatus
};
