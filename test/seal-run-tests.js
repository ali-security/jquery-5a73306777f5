/*
 * Headless-Chrome runner for the jQuery QUnit suite (test/index.html).
 * Upstream ran this suite in real browsers via TestSwarm; this script lets the
 * same suite run on CI. It loads the page, waits for QUnit to finish, then
 * prints per-module and per-failure results plus a final summary line.
 *
 * Usage: node test/seal-run-tests.js <url>
 * Requires puppeteer-core (resolved via NODE_PATH) and CHROME_BIN.
 */
/* jshint ignore:start */
"use strict";

const puppeteer = require( "puppeteer-core" );

const url = process.argv[ 2 ] || "http://127.0.0.1:8000/test/index.html";

// Tests that cannot pass in a current Chrome for reasons outside jQuery's code.
// They are not registered with QUnit and are reported as skipped below.
const SKIP = {
	"Check CSP (https://developer.mozilla.org/en-US/docs/Security/CSP) restrictions":
		"current Chrome sends a CSP report for the inline-event-handler attribute " +
		"jQuery 1.11's event support probe sets (src/event/support.js); 2014 browsers did not",
	"#14379 - jQuery.ajax() on unload":
		"Chrome has blocked synchronous XHR during page unload since Chrome 80",
	"fractions (see #7730 and #7885)":
		"Chrome LayoutNG snaps positions to 1/64px, so offset() returns 999.984375 for 1000"
};

( async () => {
	const browser = await puppeteer.launch( {
		executablePath: process.env.CHROME_BIN,
		headless: "new",
		args: [
			"--no-sandbox",
			"--disable-dev-shm-usage",

			// Chrome now ignores unload handlers by default; the suite tests them
			"--disable-features=DeprecateUnload,DeprecateUnloadByAllowList"
		]
	} );
	const page = await browser.newPage();
	await page.setViewport( { width: 1280, height: 1024 } );
	page.on( "pageerror", ( e ) => console.log( "PAGE ERROR: " + e.message ) );
	page.on( "dialog", ( d ) => d.dismiss() );
	page.on( "console", ( m ) => {
		if ( /Content.Security.Policy|Refused to/i.test( m.text() ) ) {
			console.log( "CSP CONSOLE: " + m.text().slice( 0, 400 ) );
		}
	} );

	// Wrap QUnit's global test() as soon as qunit.js exports it.
	await page.evaluateOnNewDocument( ( skip ) => {
		let real;
		window.__sealSkipped = [];
		Object.defineProperty( window, "test", {
			configurable: true,
			get: () => real,
			set: ( fn ) => {
				real = function( name ) {
					if ( Object.prototype.hasOwnProperty.call( skip, name ) ) {
						window.__sealSkipped.push( {
							module: window.QUnit && QUnit.config.currentModule || "",
							name: name,
							reason: skip[ name ]
						} );
						return;
					}
					return fn.apply( this, arguments );
				};
			}
		} );
	}, SKIP );

	console.log( "Loading " + url );
	await page.goto( url, { waitUntil: "load", timeout: 120000 } );

	let lastCount = -1;
	const progress = setInterval( async () => {
		try {
			const n = await page.evaluate( () =>
				document.querySelectorAll( "#qunit-tests > li.pass, #qunit-tests > li.fail" ).length );
			if ( n !== lastCount ) {
				console.log( "... " + n + " tests finished" );
				lastCount = n;
			}
		} catch ( e ) {}
	}, 30000 );

	await page.waitForFunction( () => {
		const r = document.getElementById( "qunit-testresult" );
		return r && /completed/.test( r.textContent );
	}, { timeout: 30 * 60 * 1000, polling: 1000 } );
	clearInterval( progress );

	const data = await page.evaluate( () => {
		const tests = Array.prototype.map.call(
			document.querySelectorAll( "#qunit-tests > li" ), ( li ) => {
				const mod = li.querySelector( ".module-name" );
				const name = li.querySelector( ".test-name" );
				return {
					status: li.className.split( /\s+/ ).indexOf( "fail" ) >= 0 ? "fail" : "pass",
					module: mod ? mod.textContent : "",
					name: name ? name.textContent : "",
					failed: Array.prototype.map.call(
						li.querySelectorAll( "ol li.fail" ),
						( a ) => a.textContent.slice( 0, 600 ) )
				};
			} );
		return {
			tests: tests,
			summary: document.getElementById( "qunit-testresult" ).textContent,
			skipped: window.__sealSkipped
		};
	} );
	await browser.close();

	const modules = {};
	let passed = 0, failed = 0;
	data.tests.forEach( ( t ) => {
		const m = modules[ t.module ] || ( modules[ t.module ] = { pass: 0, fail: 0 } );
		m[ t.status ]++;
		if ( t.status === "pass" ) {
			passed++;
		} else {
			failed++;
		}
	} );

	console.log( "\n==== Per-module results ====" );
	Object.keys( modules ).forEach( ( m ) => {
		console.log( "module " + m + ": " + modules[ m ].pass + " passed, " +
			modules[ m ].fail + " failed" );
	} );

	if ( failed ) {
		console.log( "\n==== Failed tests ====" );
		data.tests.filter( ( t ) => t.status === "fail" ).forEach( ( t ) => {
			console.log( "FAIL " + t.module + " :: " + t.name );
			t.failed.forEach( ( a ) => console.log( "    - " + a.replace( /\s+/g, " " ) ) );
		} );
	}

	console.log( "\n==== Skipped tests ====" );
	data.skipped.forEach( ( t ) => {
		console.log( "SKIPPED " + t.module + " :: " + t.name + " -- " + t.reason );
	} );

	console.log( "\n==== QUnit summary ====" );
	console.log( data.summary.replace( /\s+/g, " " ).trim() );
	console.log( "jQuery QUnit suite: " + data.tests.length + " tests, " + passed +
		" passed, " + failed + " failed, " + data.skipped.length + " skipped" );
	process.exit( failed ? 1 : 0 );
} )().catch( ( e ) => {
	console.error( e );
	process.exit( 2 );
} );
