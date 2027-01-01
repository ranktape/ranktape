<?php
/**
 * Removing the plugin removes its settings and the WooCommerce webhooks it created.
 */
if ( ! defined( 'WP_UNINSTALL_PLUGIN' ) ) {
	exit;
}
if ( function_exists( 'wc_get_webhook' ) ) {
	foreach ( (array) get_option( 'ranktape_wc_webhooks', array() ) as $ranktape_id ) {
		$ranktape_hook = wc_get_webhook( $ranktape_id );
		if ( $ranktape_hook ) {
			$ranktape_hook->delete( true );
		}
	}
}
delete_option( 'ranktape_settings' );
delete_option( 'ranktape_wc_webhooks' );
