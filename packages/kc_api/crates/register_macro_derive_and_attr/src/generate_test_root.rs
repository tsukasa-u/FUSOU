use proc_macro::TokenStream;
use quote::quote;
use syn::DeriveInput;

pub fn generate_test_root(ast: &DeriveInput) -> Result<TokenStream, syn::Error> {
    match ast.data {
        syn::Data::Struct(_) => {
            let struct_name = &ast.ident;
            let (impl_generics, type_generics, where_clause) = ast.generics.split_for_impl();

            let struct_name_str = struct_name.to_string();
            let serde_from_str = match struct_name_str.as_str() {
                "Res" => {
                    quote! {
                        let data_removed_bom: String = data.replace('\u{feff}', "");
                        let data_removed_svdata: String = data_removed_bom.replace("svdata=", "");
                        let data_removed_metadata = re_metadata.replace(&data_removed_svdata, "");
                        let root_wrap: Result<#struct_name, serde_json::Error> = serde_json::from_str(data_removed_metadata.as_ref());
                    }
                }
                "Req" => {
                    quote! {
                        let data_removed_bom: String = data.replace('\u{feff}', "");
                        let data_removed_svdata: String = data_removed_bom;
                        let data_removed_metadata = re_metadata.replace(&data_removed_svdata, "");
                        let data_replaced = data_removed_metadata.replace("%5B", "[").replace("%5D", "]").replace("%2C", ",").replace("%3A", ":");
                        let root_wrap: Result<#struct_name, serde_qs::Error> = serde_qs::from_str(data_replaced.as_str());
                    }
                }
                _ => {
                    return Err(syn::Error::new_spanned(
                        &ast.ident,
                        "#[generate_test_root] is only defined for structs(Res, Req), not for others.",
                    ));
                }
            };

            let expanded = quote! {
                #[cfg(test)]
                impl #impl_generics TraitForRoot for #struct_name #type_generics #where_clause {
                    fn test_deserialize<I>(iter_file_path: I) -> register_trait::LogMapType
                    where
                        I: Iterator<Item = std::path::PathBuf>,
                    {
                        let mut log_map: register_trait::LogMapType = std::collections::HashMap::new();
                        let re_metadata = regex::Regex::new(r"---\r?\n.*\r?\n.*\r?\n.*\r?\n.*\s*---\r?\n").unwrap();

                        for file_path in iter_file_path {
                            match std::fs::read_to_string(&file_path) {
                                Ok(data) => {
                                    #serde_from_str
                                    match root_wrap {
                                        Ok(root) => {
                                            root.test_extra(&mut log_map);
                                            root.test_type_value(&mut log_map);
                                            root.test_integration(&mut log_map);
                                        }
                                        Err(e) => {
                                            println!("\x1b[38;5;8m Failed to parse JSON({file_path:?}): {e}\x1b[m ");
                                            let key = (
                                                "deserialize_json".to_string(),
                                                stringify!(#struct_name).to_string(),
                                                "_".to_string(),
                                            );
                                            log_map
                                                .entry(key)
                                                .or_default()
                                                .push(format!("Failed to parse JSON({file_path:?}): {e}\r\n{data_removed_svdata:#?}"));
                                        }
                                    }
                                }
                                Err(e) => {
                                    println!("\x1b[38;5;8m Failed to read file ({file_path:?}): {e}\x1b[m ");
                                    let key = (
                                        "deserialize_json".to_string(),
                                        stringify!(#struct_name).to_string(),
                                        "_".to_string(),
                                    );
                                    log_map
                                        .entry(key)
                                        .or_default()
                                        .push(format!("Failed to read file ({file_path:?}): {e}"));
                                }
                            }
                        }
                        log_map
                    }
                }
            };

            Ok(TokenStream::from(expanded))
        }
        _ => Err(syn::Error::new_spanned(
            &ast.ident,
            "#[generate_test_root] is only defined for structs, not for enums or unions, etc.",
        )),
    }
}
