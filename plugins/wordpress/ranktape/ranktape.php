<?php
/**
 * Plugin Name:          RankTape
 * Plugin URI:           https://ranktape.com
 * Description:          Revenue-first, privacy-friendly analytics. Adds the RankTape tracker and the live visitors widget, and matches WooCommerce orders to the visits that brought them.
 * Version:              0.6.0
 * Requires at least:    6.3
 * Requires PHP:         7.4
 * Author:               RankTape
 * License:              GPL-2.0-or-later
 * License URI:          https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain:          ranktape
 * WC requires at least: 8.0
 *
 * This connector only talks to a RankTape server over HTTPS. It contains no RankTape server code.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

define( 'RANKTAPE_VERSION', '0.6.0' );
define( 'RANKTAPE_OPTION', 'ranktape_settings' );
define( 'RANKTAPE_WEBHOOKS', 'ranktape_wc_webhooks' );

/** Settings with their defaults. */
function ranktape_defaults() {
	return array(
		'server'       => 'https://app.ranktape.com',
		'own_domain'   => '',
		'domain'       => (string) wp_parse_url( home_url(), PHP_URL_HOST ),
		'attribution'  => 0,
		'skip_admins'  => 1,
		'widget_key'   => '',
		'match_orders' => 1,
		'wc_url'       => '',
		'wc_secret'    => '',
	);
}

/**
 * This plugin used to be called OmHuman. On a site that had it, activating this one brings its settings and its
 * WooCommerce webhooks along and switches the old one off, so nothing is typed again and no visit is sent twice.
 */
function ranktape_from_old_name() {
	// The webhooks first: saving the settings looks for them, and would make a second pair.
	foreach ( array( 'omhuman_wc_webhooks' => RANKTAPE_WEBHOOKS, 'omhuman_settings' => RANKTAPE_OPTION ) as $old => $new ) {
		$value = get_option( $old, false );
		if ( false !== $value && false === get_option( $new, false ) ) {
			add_option( $new, $value );
		}
	}
	deactivate_plugins( 'omhuman/omhuman.php' );
}
register_activation_hook( __FILE__, 'ranktape_from_old_name' );

function ranktape_settings() {
	return wp_parse_args( (array) get_option( RANKTAPE_OPTION, array() ), ranktape_defaults() );
}

// ---- Front end: tracker, live widget, order matching ------------------------------------------------

add_action( 'wp_head', 'ranktape_print_scripts', 1 );

function ranktape_print_scripts() {
	$s = ranktape_settings();
	if ( is_preview() || is_customize_preview() || ! $s['domain'] ) {
		return;
	}
	// Don't count the site's own admins (on by default).
	if ( $s['skip_admins'] && current_user_can( 'manage_options' ) ) {
		return;
	}
	$server  = untrailingslashit( $s['server'] );
	$tracker = array(
		'src'       => esc_url( $s['own_domain'] ? $s['own_domain'] . '/s.js' : $server . '/js/omh.js' ),
		'defer'     => true,
		'data-site' => $s['domain'],
	);
	// Own tracking domain: ad blockers that block analytics services stop hiding visitors.
	if ( $s['own_domain'] ) {
		$tracker['data-api'] = esc_url( $s['own_domain'] . '/e' );
	}
	if ( $s['attribution'] ) {
		$tracker['data-attribution'] = 'true';
	}
	wp_print_script_tag( $tracker );

	if ( $s['widget_key'] ) {
		wp_print_script_tag(
			array(
				'src'      => esc_url( $server . '/js/live.js' ),
				'defer'    => true,
				'data-key' => $s['widget_key'],
			)
		);
	}

	if ( $s['match_orders'] && class_exists( 'WooCommerce' ) ) {
		// Keep the visit reference (omh.ref(): a random id, no personal data) in a first-party
		// session cookie, so the order can be matched to the visit when it is placed.
		wp_print_inline_script_tag(
			'(function(){function s(){try{var r=window.omh&&window.omh.ref&&window.omh.ref();if(r){document.cookie="omh_ref="+encodeURIComponent(r)+"; path=/; SameSite=Lax"+(location.protocol==="https:"?"; Secure":"")}}catch(e){}}document.addEventListener("DOMContentLoaded",function(){setTimeout(s,50)});window.addEventListener("pagehide",s)})();'
		);
	}
}

// ---- Google Search Console: the proof that the site is yours --------------------------------------------

add_action( 'init', 'ranktape_google_file', 0 );

/**
 * When the owner adds the site to Google in RankTape, Google looks for a small file with a name of its own
 * (/google1234abcd.html). There is no file to upload: this answers for it, with the words Google asks for. Only for the
 * name RankTape says Google gave for this very site, and the answer is kept, because Google comes back to look again.
 */
function ranktape_google_file() {
	$path = isset( $_SERVER['REQUEST_URI'] ) ? (string) wp_parse_url( esc_url_raw( wp_unslash( $_SERVER['REQUEST_URI'] ) ), PHP_URL_PATH ) : '';
	if ( ! preg_match( '#^/(google[a-z0-9]{8,60}\.html)$#', $path, $m ) ) {
		return;
	}
	$file = $m[1];
	if ( get_option( 'ranktape_google_file', '' ) !== $file ) {
		$s = ranktape_settings();
		// One question to RankTape every five seconds at most, however many names a stranger tries.
		if ( ! $s['domain'] || get_transient( 'ranktape_google_asked' ) ) {
			return;
		}
		set_transient( 'ranktape_google_asked', 1, 5 );
		$answer = wp_remote_get(
			untrailingslashit( $s['server'] ) . '/api/google-file?site=' . rawurlencode( $s['domain'] ) . '&file=' . rawurlencode( $file ),
			array( 'timeout' => 5 )
		);
		if ( is_wp_error( $answer ) || 200 !== wp_remote_retrieve_response_code( $answer ) || 'google-site-verification: ' . $file !== trim( wp_remote_retrieve_body( $answer ) ) ) {
			return;
		}
		update_option( 'ranktape_google_file', $file, false );
	}
	status_header( 200 );
	header( 'Content-Type: text/html; charset=utf-8' );
	header( 'X-Robots-Tag: noindex' );
	echo 'google-site-verification: ' . esc_html( $file );
	exit;
}

// ---- AI and search bots reading the site --------------------------------------------------------------

add_action( 'template_redirect', 'ranktape_note_reader', 0 );

/**
 * ChatGPT, Claude and the others read pages without running scripts, so the tracker can't see them. WordPress can: when
 * one asks for a page, this tells RankTape which page it was. Never for a person. The page doesn't wait for it. A page
 * that a cache answers without WordPress isn't seen.
 */
function ranktape_note_reader() {
	$ua = isset( $_SERVER['HTTP_USER_AGENT'] ) ? sanitize_text_field( wp_unslash( $_SERVER['HTTP_USER_AGENT'] ) ) : '';
	if ( ! preg_match( '/bot|crawl|spider|slurp|gpt|claude|anthropic|perplexity|google-|meta-|cohere|mistral|duckassist|ranktape-check/i', $ua ) ) {
		return;
	}
	$s = ranktape_settings();
	if ( ! $s['domain'] || is_feed() || is_robots() || is_favicon() ) {
		return;
	}
	// The bot's own address, also when the site is behind Cloudflare or another proxy: RankTape checks that it is who it says.
	$ip = '';
	foreach ( array( 'HTTP_CF_CONNECTING_IP', 'HTTP_X_FORWARDED_FOR', 'REMOTE_ADDR' ) as $key ) {
		if ( ! empty( $_SERVER[ $key ] ) ) {
			$first = explode( ',', sanitize_text_field( wp_unslash( $_SERVER[ $key ] ) ) );
			$ip    = trim( $first[0] );
			break;
		}
	}
	$path = isset( $_SERVER['REQUEST_URI'] ) ? esc_url_raw( wp_unslash( $_SERVER['REQUEST_URI'] ) ) : '/';
	wp_remote_post(
		untrailingslashit( $s['server'] ) . '/api/bot',
		array(
			'blocking' => false,
			'timeout'  => 2,
			'headers'  => array( 'Content-Type' => 'application/json' ),
			'body'     => wp_json_encode(
				array(
					's' => $s['domain'],
					'u' => ( is_ssl() ? 'https://' : 'http://' ) . wp_parse_url( home_url(), PHP_URL_HOST ) . $path,
					'a' => $ua,
					'i' => $ip,
					'c' => is_404() ? 404 : 200,
				)
			),
		)
	);
}

// ---- WooCommerce ------------------------------------------------------------------------------------

add_action(
	'before_woocommerce_init',
	function () {
		if ( class_exists( '\Automattic\WooCommerce\Utilities\FeaturesUtil' ) ) {
			\Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility( 'custom_order_tables', __FILE__, true );
			\Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility( 'cart_checkout_blocks', __FILE__, true );
		}
	}
);

/** The visit reference saved by the browser, if it looks valid. */
function ranktape_ref_from_cookie() {
	if ( empty( $_COOKIE['omh_ref'] ) ) {
		return '';
	}
	$ref = sanitize_text_field( wp_unslash( $_COOKIE['omh_ref'] ) );
	return preg_match( '/^[A-Za-z0-9_:.-]{3,80}$/', $ref ) ? $ref : '';
}

/** Save the visit reference on a new order (classic and block checkout). RankTape reads it from the order webhook. */
function ranktape_save_order_ref( $order ) {
	$s = ranktape_settings();
	if ( ! $s['match_orders'] || ! ( $order instanceof WC_Order ) || $order->get_meta( 'omh_ref' ) ) {
		return;
	}
	$ref = ranktape_ref_from_cookie();
	if ( '' === $ref ) {
		return;
	}
	$order->update_meta_data( 'omh_ref', $ref );
	$order->save();
}
add_action( 'woocommerce_checkout_order_created', 'ranktape_save_order_ref' );
add_action( 'woocommerce_store_api_checkout_order_processed', 'ranktape_save_order_ref' );

/**
 * Create, update or remove the WooCommerce webhooks that send orders to RankTape.
 * The URL and secret come from RankTape → Settings → Revenue → WooCommerce.
 */
function ranktape_sync_webhooks( $s ) {
	if ( ! class_exists( 'WC_Webhook' ) || ! function_exists( 'wc_get_webhook' ) ) {
		return;
	}
	$ids = (array) get_option( RANKTAPE_WEBHOOKS, array() );
	if ( ! $s['wc_url'] || ! $s['wc_secret'] ) {
		foreach ( $ids as $id ) {
			$hook = wc_get_webhook( $id );
			if ( $hook ) {
				$hook->delete( true );
			}
		}
		delete_option( RANKTAPE_WEBHOOKS );
		return;
	}
	$saved = array();
	foreach ( array( 'order.created', 'order.updated' ) as $topic ) {
		$hook = isset( $ids[ $topic ] ) ? wc_get_webhook( $ids[ $topic ] ) : null;
		if ( ! $hook ) {
			$hook = new WC_Webhook();
		}
		$hook->set_name( 'RankTape: ' . $topic );
		$hook->set_topic( $topic );
		$hook->set_delivery_url( $s['wc_url'] );
		$hook->set_secret( $s['wc_secret'] );
		$hook->set_api_version( 'wp_api_v3' );
		$hook->set_status( 'active' );
		if ( ! $hook->get_user_id() ) {
			$hook->set_user_id( get_current_user_id() );
		}
		$saved[ $topic ] = $hook->save();
	}
	update_option( RANKTAPE_WEBHOOKS, $saved, false );
}

add_action(
	'update_option_' . RANKTAPE_OPTION,
	function ( $old, $new ) {
		ranktape_sync_webhooks( wp_parse_args( (array) $new, ranktape_defaults() ) );
	},
	10,
	2
);
add_action(
	'add_option_' . RANKTAPE_OPTION,
	function ( $name, $value ) {
		ranktape_sync_webhooks( wp_parse_args( (array) $value, ranktape_defaults() ) );
	},
	10,
	2
);

// ---- Settings page ----------------------------------------------------------------------------------

add_action(
	'admin_init',
	function () {
		register_setting(
			'ranktape',
			RANKTAPE_OPTION,
			array(
				'type'              => 'array',
				'sanitize_callback' => 'ranktape_sanitize',
				'default'           => ranktape_defaults(),
			)
		);
	}
);

add_action(
	'admin_menu',
	function () {
		add_options_page( 'RankTape', 'RankTape', 'manage_options', 'ranktape', 'ranktape_settings_page' );
	}
);

add_filter(
	'plugin_action_links_' . plugin_basename( __FILE__ ),
	function ( $links ) {
		array_unshift( $links, '<a href="' . esc_url( admin_url( 'options-general.php?page=ranktape' ) ) . '">' . esc_html__( 'Settings', 'ranktape' ) . '</a>' );
		return $links;
	}
);

function ranktape_sanitize( $in ) {
	$in  = is_array( $in ) ? $in : array();
	$out = ranktape_defaults();

	$server = esc_url_raw( trim( (string) ( $in['server'] ?? '' ) ), array( 'https', 'http' ) );
	if ( $server ) {
		$out['server'] = untrailingslashit( $server );
	}
	$domain = strtolower( trim( (string) ( $in['domain'] ?? '' ) ) );
	$domain = preg_replace( '#^https?://#', '', $domain );
	$domain = preg_replace( '#[/?].*$#', '', $domain );
	if ( preg_match( '/^[a-z0-9.-]+(:\d+)?$/', $domain ) ) {
		$out['domain'] = $domain;
	}
	foreach ( array( 'attribution', 'skip_admins', 'match_orders' ) as $key ) {
		$out[ $key ] = empty( $in[ $key ] ) ? 0 : 1;
	}
	$own = untrailingslashit( trim( (string) ( $in['own_domain'] ?? '' ) ) );
	// What RankTape shows: https://data.example.com/abc12345 (pasting the whole script address works too).
	$own               = preg_replace( '#/s\.js$#', '', $own );
	$out['own_domain'] = preg_match( '#^https://[a-z0-9.-]+/[a-z][a-z0-9]{5,31}$#', strtolower( $own ) ) ? strtolower( $own ) : '';
	$key               = trim( (string) ( $in['widget_key'] ?? '' ) );
	$out['widget_key'] = preg_match( '/^pk_[a-f0-9]{20}$/', $key ) ? $key : '';
	$out['wc_url']     = esc_url_raw( trim( (string) ( $in['wc_url'] ?? '' ) ), array( 'https', 'http' ) );
	$out['wc_secret']  = sanitize_text_field( (string) ( $in['wc_secret'] ?? '' ) );
	return $out;
}

function ranktape_settings_page() {
	if ( ! current_user_can( 'manage_options' ) ) {
		return;
	}
	$s     = ranktape_settings();
	$name  = RANKTAPE_OPTION;
	$hooks = (array) get_option( RANKTAPE_WEBHOOKS, array() );
	$woo   = class_exists( 'WooCommerce' );
	?>
	<div class="wrap">
		<h1>RankTape</h1>
		<p><?php echo esc_html__( 'Analytics that show which visits turn into revenue. Your data stays yours: no ads, no selling, no cross-site tracking.', 'ranktape' ); ?></p>
		<form method="post" action="options.php">
			<?php settings_fields( 'ranktape' ); ?>
			<table class="form-table" role="presentation">
				<tr>
					<th scope="row"><label for="omh-domain"><?php esc_html_e( 'Site in RankTape', 'ranktape' ); ?></label></th>
					<td><input id="omh-domain" class="regular-text" name="<?php echo esc_attr( $name ); ?>[domain]" value="<?php echo esc_attr( $s['domain'] ); ?>">
					<p class="description"><?php esc_html_e( 'The domain you added in RankTape, e.g. example.com.', 'ranktape' ); ?></p></td>
				</tr>
				<tr>
					<th scope="row"><label for="omh-own"><?php esc_html_e( 'Own tracking domain', 'ranktape' ); ?></label></th>
					<td><input id="omh-own" class="regular-text code" placeholder="https://data.example.com/abc12345" name="<?php echo esc_attr( $name ); ?>[own_domain]" value="<?php echo esc_attr( $s['own_domain'] ); ?>">
					<p class="description"><?php esc_html_e( 'Optional. Stops most ad blockers hiding your visitors. Set it up in RankTape → Settings → Install, then paste the address it gives you here.', 'ranktape' ); ?></p></td>
				</tr>
				<tr>
					<th scope="row"><?php esc_html_e( 'Tracking', 'ranktape' ); ?></th>
					<td>
						<label><input type="checkbox" name="<?php echo esc_attr( $name ); ?>[skip_admins]" value="1" <?php checked( $s['skip_admins'] ); ?>> <?php esc_html_e( "Don't count visits by site admins", 'ranktape' ); ?></label><br>
						<label><input type="checkbox" name="<?php echo esc_attr( $name ); ?>[attribution]" value="1" <?php checked( $s['attribution'] ); ?>> <?php esc_html_e( 'Recognise returning visitors across days (stores a random id in the browser; may need consent in the EU/UK)', 'ranktape' ); ?></label>
					</td>
				</tr>
				<tr>
					<th scope="row"><label for="omh-widget"><?php esc_html_e( 'Live visitors widget', 'ranktape' ); ?></label></th>
					<td><input id="omh-widget" class="regular-text code" placeholder="pk_…" name="<?php echo esc_attr( $name ); ?>[widget_key]" value="<?php echo esc_attr( $s['widget_key'] ); ?>">
					<p class="description"><?php esc_html_e( 'Paste the public key from RankTape → Widget to show the real number of people on your site. Leave empty to hide it.', 'ranktape' ); ?></p></td>
				</tr>
				<?php if ( $woo ) : ?>
				<tr>
					<th scope="row"><?php esc_html_e( 'WooCommerce revenue', 'ranktape' ); ?></th>
					<td>
						<label><input type="checkbox" name="<?php echo esc_attr( $name ); ?>[match_orders]" value="1" <?php checked( $s['match_orders'] ); ?>> <?php esc_html_e( 'Match each order to the visit that brought it', 'ranktape' ); ?></label>
						<p><input class="large-text code" placeholder="<?php esc_attr_e( 'Webhook URL from RankTape → Revenue → WooCommerce', 'ranktape' ); ?>" name="<?php echo esc_attr( $name ); ?>[wc_url]" value="<?php echo esc_attr( $s['wc_url'] ); ?>"></p>
						<p><input class="regular-text code" type="password" autocomplete="off" placeholder="<?php esc_attr_e( 'Secret from the same screen', 'ranktape' ); ?>" name="<?php echo esc_attr( $name ); ?>[wc_secret]" value="<?php echo esc_attr( $s['wc_secret'] ); ?>"></p>
						<p class="description">
							<?php
							echo $hooks
								? esc_html__( 'Connected: orders are sent to RankTape when they are paid or refunded.', 'ranktape' )
								: esc_html__( 'Paste both values and save: the plugin creates the WooCommerce webhooks for you.', 'ranktape' );
							?>
						</p>
					</td>
				</tr>
				<?php endif; ?>
				<tr>
					<th scope="row"><label for="omh-server"><?php esc_html_e( 'RankTape server', 'ranktape' ); ?></label></th>
					<td><input id="omh-server" class="regular-text code" name="<?php echo esc_attr( $name ); ?>[server]" value="<?php echo esc_attr( $s['server'] ); ?>">
					<p class="description"><?php esc_html_e( 'Only change this if you run RankTape on your own server.', 'ranktape' ); ?></p></td>
				</tr>
			</table>
			<?php submit_button(); ?>
		</form>
		<p><a class="button" href="<?php echo esc_url( $s['server'] . '/?site=' . rawurlencode( $s['domain'] ) ); ?>" target="_blank" rel="noopener"><?php esc_html_e( 'Open my RankTape dashboard', 'ranktape' ); ?></a></p>
	</div>
	<?php
}

// ---- Privacy policy text --------------------------------------------------------------------------

add_action(
	'admin_init',
	function () {
		if ( ! function_exists( 'wp_add_privacy_policy_content' ) ) {
			return;
		}
		$text = '<p>' . esc_html__( 'We use RankTape to understand how visitors use this site and which pages lead to purchases. RankTape does not use cookies by default and does not store IP addresses; visitors are counted with a daily-changing anonymous hash. Location is only kept at city level.', 'ranktape' ) . '</p>'
			. '<p>' . esc_html__( 'When you place an order, a random visit reference (the omh_ref cookie, removed when you close the browser) is saved with the order so we can see which page or campaign led to it. It contains no personal data.', 'ranktape' ) . '</p>';
		wp_add_privacy_policy_content( 'RankTape', wp_kses_post( $text ) );
	}
);
