use std::{collections::HashSet, hash::RandomState};

use proc_macro::TokenStream;
use quote::quote;
use syn::DeriveInput;

use regex::Regex;
use sqids::Sqids;

use darling::FromDeriveInput;

use std::sync::{LazyLock, Mutex};

use crate::parse_type_path;

static STRUCT_ID: LazyLock<Mutex<HashSet<String, RandomState>>> =
    LazyLock::new(|| Mutex::new(HashSet::new()));
static RE_SPAN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"span: #\d+").expect("valid span regex"));
static RE_BYTES: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"bytes:(\d+\.\.\d+)").expect("valid bytes regex"));
static RE_SPACE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\s+").expect("valid space regex"));

#[derive(Debug, FromDeriveInput)]
#[darling(attributes(struct_test_case))]
pub struct MacroArgs4GenerateTestStruct {
    #[darling(default)]
    type_value: Option<()>,
    field_extra: Option<()>,
    integration: Option<()>,
}

pub fn generate_test_struct(ast: &DeriveInput) -> Result<TokenStream, syn::Error> {
    let args = MacroArgs4GenerateTestStruct::from_derive_input(ast).unwrap();

    let ast_str = format!("{ast:?}");

    let struct_name = &ast.ident;

    let mut test_implementation = Vec::new();
    match ast.data {
        syn::Data::Struct(ref struct_data) => {
            let replace_span = RE_SPAN.replace_all(&ast_str, "span: #_");
            let replace_bytes = RE_BYTES.replace_all(&replace_span, "bytes: (_.._)");
            let replace_space = RE_SPACE.replace_all(&replace_bytes, "");

            let ast_bytes = replace_space.as_bytes();
            let len_ast_bytes = ast_bytes.len();
            let struct_data_vec_u64: Vec<u64> = (0..len_ast_bytes)
                .step_by(8)
                .map(|i| {
                    let mut bytes = [0u8; 8];
                    let i_8 = i * 8;
                    if i_8 + 8 <= len_ast_bytes {
                        bytes.copy_from_slice(&ast_bytes[i_8..i_8 + 8]);
                    }
                    u64::from_ne_bytes(bytes)
                })
                .collect();

            let sqids = Sqids::default();
            let id = sqids.encode(&struct_data_vec_u64).unwrap();

            if !STRUCT_ID.lock().unwrap().insert(id) {
                return Ok(TokenStream::from(quote! {}));
            }

            if args.field_extra.is_some() {
                test_implementation.push(quote! {
                    #[cfg(test)]
                    fn test_extra(&self, log_map: &mut register_trait::LogMapType) {
                        let extra_field = &self.extra;
                        if !extra_field.is_empty() {
                            println!("\x1b[38;5;8m extra field is not empty: {extra_field:?}\x1b[m ");
                            let key = (
                                "field_extra".to_string(),
                                stringify!(#struct_name).to_string(),
                                "extra".to_string(),
                            );
                            log_map
                                .entry(key)
                                .or_default()
                                .push(format!("{:?}", format!("extra field is not empty: {extra_field:?}")));
                        }
                    }
                });
            }

            if args.type_value.is_some() {
                let mut assertions = Vec::new();
                for field in &struct_data.fields {
                    let ident = field.ident.as_ref().unwrap();
                    let ty = &field.ty;

                    if ident != "extra" {
                        let type_str = parse_type_path::parse(ty)?;
                        assertions.push(parse_type_path::expand_children_from_self(
                            &type_str,
                            0,
                            ident,
                            &|x: &proc_macro2::Ident| {
                                quote! {
                                    if #x.is_value() {
                                        let key = (
                                            "type_value".to_string(),
                                            stringify!(#struct_name).to_string(),
                                            stringify!(#ident).to_string(),
                                        );
                                        let log_vec = log_map.entry(key).or_default();
                                        if #x.is_null() {
                                            log_vec.push("null".to_string());
                                        } else if #x.is_boolean() {
                                            log_vec.push("boolean".to_string());
                                        } else if #x.is_number() {
                                            log_vec.push(format!("number:{:?}", #x));
                                        } else if #x.is_string() {
                                            log_vec.push("string".to_string());
                                        } else if #x.is_array() {
                                            log_vec.push(format!("array:{:?}", #x));
                                        } else if #x.is_object() {
                                            log_vec.push(format!("object:{:?}", #x));
                                        } else {
                                            log_vec.push(format!("unknown:{:?}", #x));
                                        }
                                        log_vec.sort();
                                        log_vec.dedup();
                                    }
                                }
                            },
                        ));
                    }
                }
                test_implementation.push(quote! {
                    #[cfg(test)]
                    fn test_type_value(&self, log_map: &mut register_trait::LogMapType) {
                        #(#assertions)*
                    }
                });
            }

            if args.integration.is_some() {
                let mut assertions = Vec::new();
                for field in &struct_data.fields {
                    let ident = field.ident.as_ref().unwrap();
                    let ty = &field.ty;

                    if ident != "extra" {
                        let type_str = parse_type_path::parse(ty)?;
                        assertions.push(parse_type_path::expand_children_from_self(
                            &type_str,
                            0,
                            ident,
                            &|x: &proc_macro2::Ident| {
                                quote! {
                                    if !#x.is_value() {
                                        #x.test_extra(log_map);
                                        #x.test_type_value(log_map);
                                        #x.test_integration(log_map);
                                    }
                                }
                            },
                        ));
                    }
                }

                test_implementation.push(quote! {
                    #[cfg(test)]
                    fn test_integration(&self, log_map: &mut register_trait::LogMapType) {
                        #(#assertions)*
                    }
                });
            }
        }
        _ => {
            return Err(syn::Error::new_spanned(
                &ast.ident,
                "#[generate_test_struct] is only defined for structs, not for enums or unions, etc.",
            ));
        }
    }

    let (impl_generics, ty_generics, where_clause) = ast.generics.split_for_impl();

    let expanded = quote! {
        #[cfg(test)]
        impl #impl_generics TraitForTest for #struct_name #ty_generics #where_clause {
            #(#test_implementation)*
        }
    };

    Ok(TokenStream::from(expanded))
}
