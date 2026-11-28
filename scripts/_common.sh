#!/bin/bash

#=================================================
# COMMON VARIABLES AND CUSTOM HELPERS
#=================================================

nodejs_version=22

# Die App-Dateien liegen im Paket unter sources/app (kein Download noetig)
_wop_copy_sources() {
    ynh_safe_rm "$install_dir/public"
    cp -r ../sources/app/. "$install_dir/"
    chown -R "$app:www-data" "$install_dir"
    chmod -R o-rwx "$install_dir"
}

_wop_log_dir() {
    mkdir -p "/var/log/$app"
    chown -R "$app:$app" "/var/log/$app"
    chmod 750 "/var/log/$app"
}
